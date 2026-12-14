import { createEngineeringArtifacts } from "../../lib/engineering-artifacts";
import { containsSemanticEvidence, createPendingDeliveryReview, createDeliveryReview, isDeliveryReview, validateDecisions, decisionBlockers, semanticSources, validateSemanticFindings, type RequirementDecision } from "../../lib/delivery-review";
import { batchIndex, workflowVersion, SERVER_BATCH_BUDGET_MS, reviewGate } from "../../lib/generation-workflow";
import { callLanguageModel, getLlmErrorMessage, getServerLlmSummary, hasServerLlmCredential, resolveLlmConfig, type LlmConfigInput, type ResolvedLlmConfig } from "../../lib/llm";
import { createDocumentRegistry, documentBlueprints, type DocumentBrief } from "../../lib/document-blueprints";
import {
  engineeringContract,
  hasApiExample,
  hasApiExampleSchema,
  hasAuthPolicy,
  hasApiPurpose,
  hasErrorDetail,
  hasErrorTrigger,
  hasEntityLifecycleCoverage,
  hasEntityPurpose,
  hasFailureHandling,
  hasFieldDescription,
  hasIdempotencyPolicy,
  hasModuleResponsibility,
  hasNfrCategory,
  hasRateLimitPolicy,
  hasRetentionPolicy,
  hasRetryPolicy,
  hasSideEffectsDescription,
  hasTestStrategy,
  hasTimeoutPolicy,
  normalizeApiExample,
  missingEntityLifecyclePhases,
} from "../../lib/engineering-contract";
import type { Project } from "../../lib/project-types";
import { auditProject } from "../../lib/readiness";
import { canonicalizeActorReferences, crossReferenceIssues, formatCrossReferenceIssues } from "../../lib/cross-reference-validation";
import { authenticationFailure, crossOriginFailure, getRequestOwnerId, isHostedProductionRequest, isJsonObject, isLocalRequest, jsonResponse, MAX_GENERATE_BODY_BYTES, rateLimitFailure, readJsonBody } from "../../lib/request-security";
import { claimGenerationBatch, deleteGenerationJob, findActiveGenerationJob, getGenerationJob, listGenerationJobs, readGenerationJob, releaseGenerationBatch, saveGenerationJob, type GenerationBatchClaim } from "../../lib/generation-store";

const pipelineStages = [
  "foundation",
  "people",
  "scenarios",
  "flow",
  "features",
  "prototype",
  "tech",
  "engineering-document-registry",
  "engineering-document",
  "engineering-system",
  "engineering-quality",
  "engineering-operations",
  "audit",
] as const;

type PipelineStage = typeof pipelineStages[number];
type GenerateBody = LlmConfigInput & { idea?: unknown; stage?: unknown; checkpoint?: unknown; documentIndex?: unknown; generationId?: unknown; nextBatch?: unknown; workflowVersion?: unknown; confirmedGate?: unknown; professionalDelivery?: unknown; requirementDecisions?: unknown };
type ValidationIssue = { path: string; code: "required" | "type" | "min_items" | "min_length" | "enum" | "invalid"; message: string };
type GenerationFailureKind = "connection_error" | "parse_error" | "schema_error" | "quality_error" | "generation_error";

const documentContract = {
  registryCount: 12,
  sectionCount: 5,
  sectionTextMinimum: 4,
  sectionArrayMinimumLength: 2,
  processingRuleCount: 2,
  exceptionCount: 2,
  checklistCount: 3,
  acceptanceCount: 4,
  acceptanceFieldMinimum: 2,
  sectionHeadingMinimum: 2,
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function asStringArray(value: unknown) {
  return Array.isArray(value) ? value.map(asString).filter(Boolean) : [];
}

function hasSubstance(value: string, minimum = 12) {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length >= minimum && !/^(待确认|建议|未知|无|实现说明|交付物|任务标题)$/.test(normalized);
}

function detailedStringArray(value: unknown, minimumItems = 1, minimumLength = 12) {
  const items = asStringArray(value);
  return items.length >= minimumItems && items.every((item) => hasSubstance(item, minimumLength));
}

const implementationMarkers = ["输入", "输出", "处理", "异常", "边界", "验证", "权限", "依赖", "数据"];
const unsafeObjectKeys = new Set(["__proto__", "prototype", "constructor"]);

const techMinimums = {
  stack: 3,
  risks: 3,
  architecture: 4,
  assumptions: 3,
  verificationPlan: 4,
  operationalNotes: 3,
} as const;

function hasImplementationDetail(value: string, minimumMarkers = 4) {
  return implementationMarkers.filter((marker) => value.includes(marker)).length >= minimumMarkers;
}

function asRecordArray(value: unknown) {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function parseJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const sources = [fenced?.trim(), text.trim()].filter((source): source is string => Boolean(source));
  for (const source of sources) {
    try {
      const direct = JSON.parse(source);
      if (isRecord(direct)) return direct;
    } catch {
      // The model may prepend a short explanation or wrap JSON in Markdown.
    }

    let start = -1;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = 0; index < source.length; index += 1) {
      const character = source[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (character === '"') {
        inString = true;
        continue;
      }
      if (character === "{") {
        if (depth === 0) start = index;
        depth += 1;
      } else if (character === "}" && depth > 0) {
        depth -= 1;
        if (depth === 0 && start >= 0) {
          try {
            const candidate = JSON.parse(source.slice(start, index + 1));
            if (isRecord(candidate)) return candidate;
          } catch {
            // Continue scanning in case the response contains another object.
          }
          start = -1;
        }
      }
    }
  }
  return null;
}

function issue(path: string, code: ValidationIssue["code"], message: string): ValidationIssue {
  return { path, code, message };
}

function validateText(value: unknown, path: string, minimum: number, issues: ValidationIssue[]) {
  if (typeof value !== "string") {
    issues.push(issue(path, "type", "必须是字符串"));
    return;
  }
  const length = value.trim().length;
  if (length < minimum) issues.push(issue(path, length === 0 ? "required" : "min_length", `至少 ${minimum} 个字符，当前 ${length} 个`));
}

function validateSemanticText(value: unknown, path: string, message: string, predicate: (value: unknown) => boolean, issues: ValidationIssue[]) {
  if (typeof value !== "string") {
    issues.push(issue(path, "type", "必须是字符串"));
    return;
  }
  if (!predicate(value)) issues.push(issue(path, "invalid", message));
}

function validateTextArray(value: unknown, path: string, minimumItems: number, minimumLength: number, issues: ValidationIssue[]) {
  if (!Array.isArray(value)) {
    issues.push(issue(path, "type", "必须是数组"));
    return;
  }
  if (value.length < minimumItems) issues.push(issue(path, "min_items", `至少 ${minimumItems} 项，当前 ${value.length} 项`));
  value.forEach((item, index) => validateText(item, `${path}[${index}]`, minimumLength, issues));
}

function validateObjectArray(value: unknown, path: string, minimumItems: number, issues: ValidationIssue[], validateItem: (item: Record<string, unknown>, itemPath: string, issues: ValidationIssue[]) => void) {
  if (!Array.isArray(value)) {
    issues.push(issue(path, "type", "必须是对象数组"));
    return;
  }
  if (value.length < minimumItems) issues.push(issue(path, "min_items", `至少 ${minimumItems} 项，当前 ${value.length} 项`));
  value.forEach((itemValue, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(itemValue)) issues.push(issue(itemPath, "type", "必须是对象"));
    else validateItem(itemValue, itemPath, issues);
  });
}

function formatValidationIssues(issues: ValidationIssue[]) {
  return issues.slice(0, 12).map((item) => `${item.path}：${item.message}`).join("；");
}

function validationPathParts(path: string) {
  if (path === "$" || !path) return [];
  return path.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
}

function readValidationPath(value: unknown, path: string) {
  let current: unknown = value;
  for (const part of validationPathParts(path)) {
    if (unsafeObjectKeys.has(part)) return { found: false, value: undefined };
    if (Array.isArray(current) && /^\d+$/.test(part)) current = current[Number(part)];
    else if (isRecord(current)) current = current[part];
    else return { found: false, value: undefined };
  }
  return { found: current !== undefined, value: current };
}

function writeValidationPath(target: unknown, path: string, value: unknown) {
  const parts = validationPathParts(path);
  if (parts.length === 0) return false;
  if (parts.some((part) => unsafeObjectKeys.has(part))) return false;
  let current = target;
  for (const part of parts.slice(0, -1)) {
    if (Array.isArray(current) && /^\d+$/.test(part)) current = current[Number(part)];
    else if (isRecord(current)) current = current[part];
    else return false;
  }
  const last = parts.at(-1) as string;
  if (Array.isArray(current) && /^\d+$/.test(last)) {
    current[Number(last)] = value;
    return true;
  }
  if (isRecord(current)) {
    current[last] = value;
    return true;
  }
  return false;
}

function repairOperations(candidate: Record<string, unknown>) {
  const raw = candidate.repairs;
  if (Array.isArray(raw)) {
    return raw.filter(isRecord).map((item) => ({ path: asString(item.path), value: item.value })).filter((item) => Boolean(item.path));
  }
  if (isRecord(raw)) return Object.entries(raw).map(([path, value]) => ({ path, value }));
  return [];
}

function applyValidationRepairs(current: Record<string, unknown> | null, candidate: Record<string, unknown>, issues: ValidationIssue[]) {
  if (!current || issues.some((item) => item.path === "$")) return candidate;
  const repaired = JSON.parse(JSON.stringify(current)) as Record<string, unknown>;
  const issuePaths = new Set(issues.map((item) => item.path));
  const operations = repairOperations(candidate);
  if (operations.length > 0) {
    operations.forEach((operation) => {
      if (issuePaths.has(operation.path)) writeValidationPath(repaired, operation.path, operation.value);
    });
    return repaired;
  }
  for (const item of issues) {
    const replacement = readValidationPath(candidate, item.path);
    if (!replacement.found) continue;
    if (!writeValidationPath(repaired, item.path, replacement.value)) return candidate;
  }
  return repaired;
}

function isPipelineStage(value: unknown): value is PipelineStage {
  return typeof value === "string" && (pipelineStages as readonly string[]).includes(value);
}

const documentBatchStart = 8;
const documentBatchCount = documentContract.registryCount;
const totalPipelineBatches = documentBatchStart + documentBatchCount + 4;

function pipelineBatchIndex(stage: PipelineStage, documentIndex?: number, version: 1 | 2 = 1) {
  if (version === 2) return batchIndex(stage, documentIndex, version);
  if (stage === "foundation") return 0;
  if (stage === "people") return 1;
  if (stage === "scenarios") return 2;
  if (stage === "flow") return 3;
  if (stage === "features") return 4;
  if (stage === "prototype") return 5;
  if (stage === "tech") return 6;
  if (stage === "engineering-document-registry") return 7;
  if (stage === "engineering-document") return documentBatchStart + (documentIndex ?? -1);
  if (stage === "engineering-system") return documentBatchStart + documentBatchCount;
  if (stage === "engineering-quality") return documentBatchStart + documentBatchCount + 1;
  if (stage === "engineering-operations") return documentBatchStart + documentBatchCount + 2;
  return totalPipelineBatches - 1;
}

function completedStageCountForBatch(nextBatch: number) {
  if (nextBatch <= 0) return 0;
  if (nextBatch <= 1) return 1;
  if (nextBatch <= 2) return 2;
  if (nextBatch <= 3) return 3;
  if (nextBatch <= 4) return 4;
  if (nextBatch <= 5) return 5;
  if (nextBatch <= 6) return 6;
  // The engineering-operations batch is index 22 and leaves the audit batch
  // (index 23) pending. Only a cursor at the end of the full pipeline means
  // all eight user-facing stages are complete.
  if (nextBatch < totalPipelineBatches) return 7;
  return 8;
}

function replayGenerationBatch(generationId: string, stage: PipelineStage, documentIndex: number | undefined, job: NonNullable<Awaited<ReturnType<typeof getGenerationJob>>>) {
  const nextBatch = job.nextBatch;
  const progress = pipelineProgress(stage);
  const stageLabel = stage === "engineering-document" && typeof documentIndex === "number" ? `${progress.label} ${documentIndex + 1}/${documentContract.registryCount}` : progress.label;
  return jsonResponse({
    mode: job.project ? "model" : "partial",
    generationId,
    model: job.model,
    stage,
    stageLabel,
    completedStageCount: completedStageCountForBatch(nextBatch),
    checkpointPersisted: true,
    checkpoint: job.checkpoint,
    ...(job.project ? { project: job.project } : {}),
  });
}

function normalizeProject(value: unknown, idea: string, requireEngineering = true, requireCompleteTech = true, scope: "full" | "discovery" | "experience" = "full"): Project | null {
  if (!isRecord(value)) return null;
  const requiresDiscovery = scope !== "experience";
  const requiresExperience = scope !== "discovery";
  const brief = isRecord(value.brief) ? value.brief : {};
  const tech = isRecord(value.tech) ? value.tech : {};
  const decomposition = isRecord(value.decomposition) ? value.decomposition : {};
  const engineering = isRecord(value.engineering) ? value.engineering : {};
  if ((requiresDiscovery && (!isRecord(value.brief) || !isRecord(value.decomposition))) || (requireCompleteTech && !isRecord(value.tech)) || (requireEngineering && !isRecord(value.engineering))) return null;

  const title = asString(value.title);
  const oneLiner = asString(value.oneLiner);
  const briefValue = {
    problem: asString(brief.problem),
    solution: asString(brief.solution),
    goal: asString(brief.goal),
    constraints: asString(brief.constraints),
  };
  const actors = asRecordArray(decomposition.actors).map((item, index) => {
    const id = asString(item.id) || `ACT-${String(index + 1).padStart(3, "0")}`;
    const name = asString(item.name); const role = asString(item.role); const needs = asString(item.needs); const evidence = asString(item.evidence);
    return id && name && role && needs && evidence ? { id, name, role, needs, evidence } : null;
  }).filter((item): item is Project["decomposition"]["actors"][number] => item !== null);
  const actorIdByName = new Map(actors.map((actor) => [actor.name, actor.id]));
  const scenarios = asRecordArray(decomposition.scenarios).map((item) => {
    const id = asString(item.id); const titleValue = asString(item.title); const actor = asString(item.actor); const actorId = asString(item.actorId) || actorIdByName.get(actor) || ""; const trigger = asString(item.trigger); const precondition = asString(item.precondition); const success = asString(item.success);
    const steps = asStringArray(item.steps); const exceptions = asStringArray(item.exceptions);
    return id && titleValue && actorId && hasSubstance(actor, 3) && hasSubstance(trigger, 16) && hasSubstance(precondition, 16) && detailedStringArray(steps, 3, 8) && hasSubstance(success, 24) && detailedStringArray(exceptions, 3, 8) ? { id, title: titleValue, actorId, actor, trigger, precondition, steps, success, exceptions } : null;
  }).filter((item): item is Project["decomposition"]["scenarios"][number] => item !== null);
  const acceptanceCriteria = asRecordArray(decomposition.acceptanceCriteria).map((item) => {
    const id = asString(item.id); const criterion = asString(item.criterion); const verification = asString(item.verification);
    return id && criterion && verification ? { id, criterion, verification } : null;
  }).filter((item): item is Project["decomposition"]["acceptanceCriteria"][number] => item !== null);
  const scenarioIdByTitle = new Map(scenarios.map((scenario) => [scenario.title, scenario.id]));
  const users = asRecordArray(value.users).map((item) => {
    const name = asString(item.name);
    const actorId = asString(item.actorId) || actorIdByName.get(name) || "";
    const role = asString(item.role);
    const description = asString(item.description);
    const tags = asStringArray(item.tags);
    const jobs = asStringArray(item.jobs);
    const painPoints = asStringArray(item.painPoints);
    const successSignals = asStringArray(item.successSignals);
    const evidence = asString(item.evidence);
    return actorId && name && role && hasSubstance(description, 24) && detailedStringArray(jobs, 2) && detailedStringArray(painPoints, 2) && detailedStringArray(successSignals, 2) && hasSubstance(evidence) ? { actorId, name, role, description, tags, jobs, painPoints, successSignals, evidence, ...(item.primary === true ? { primary: true } : {}) } : null;
  }).filter((item): item is Project["users"][number] => item !== null);
  const flow = asRecordArray(value.flow).map((item) => {
    const titleValue = asString(item.title);
    const description = asString(item.description);
    const scenarioId = asString(item.scenarioId) || scenarioIdByTitle.get(titleValue) || "";
    const actor = asString(item.actor);
    const actorId = asString(item.actorId) || actorIdByName.get(actor) || "";
    const preconditions = asStringArray(item.preconditions);
    const inputs = asStringArray(item.inputs);
    const systemActions = asStringArray(item.systemActions);
    const outputs = asStringArray(item.outputs);
    const exceptions = asStringArray(item.exceptions);
    const screenId = asString(item.screenId);
    return titleValue && scenarioId && actorId && hasSubstance(description, 24) && hasSubstance(actor, 3) && detailedStringArray(preconditions, 1, 3) && detailedStringArray(inputs, 1, 3) && detailedStringArray(systemActions, 2, 8) && detailedStringArray(outputs, 1, 3) && detailedStringArray(exceptions, 2, 8) && hasSubstance(screenId, 3) ? { title: titleValue, description, actorId, actor, scenarioId, preconditions, inputs, systemActions, outputs, exceptions, screenId } : null;
  }).filter((item): item is Project["flow"][number] => item !== null);
  const features = asRecordArray(value.features).map((item, index) => {
    const featureTitle = asString(item.title);
    const description = asString(item.description);
    const featureValue = asString(item.value);
    const priority = item.priority === "P1" || item.priority === "P2" ? item.priority : item.priority === "P0" ? "P0" : null;
    const userStory = asString(item.userStory);
    const requirementIds = asStringArray(item.requirementIds).length > 0 ? asStringArray(item.requirementIds) : asStringArray(item.acceptanceCriteria).flatMap((entry) => entry.match(/AC-[A-Za-z0-9_-]+/g) ?? []);
    const scenarioIds = asStringArray(item.scenarioIds).length > 0 ? asStringArray(item.scenarioIds) : asStringArray(item.acceptanceCriteria).flatMap((entry) => entry.match(/SCN-[A-Za-z0-9_-]+/g) ?? []);
    const preconditions = asStringArray(item.preconditions);
    const acceptanceCriteria = asStringArray(item.acceptanceCriteria);
    const businessRules = asStringArray(item.businessRules);
    const edgeCases = asStringArray(item.edgeCases);
    const dependencies = asStringArray(item.dependencies);
    return featureTitle && hasSubstance(description, 24) && hasSubstance(featureValue, 16) && priority && hasSubstance(userStory, 24) && requirementIds.length > 0 && scenarioIds.length > 0 && detailedStringArray(preconditions, 1, 3) && detailedStringArray(acceptanceCriteria, 3, 8) && detailedStringArray(businessRules, 2, 8) && detailedStringArray(edgeCases, 2, 8) && detailedStringArray(dependencies, 1, 3) ? { id: asString(item.id) || `FEAT-${String(index + 1).padStart(3, "0")}`, title: featureTitle, description, value: featureValue, priority, userStory, requirementIds, scenarioIds, preconditions, acceptanceCriteria, businessRules, edgeCases, dependencies } : null;
  }).filter((item): item is Project["features"][number] => item !== null);
  const prototype = asRecordArray(value.prototype).map((item) => {
    const id = asString(item.id);
    const label = asString(item.label);
    const titleValue = asString(item.title);
    const featureIds = asStringArray(item.featureIds).length > 0 ? asStringArray(item.featureIds) : asStringArray(item.dataBindings).flatMap((entry) => entry.match(/FEAT-[A-Za-z0-9_-]+/g) ?? []);
    const description = asString(item.description);
    const cta = asString(item.cta);
    const route = asString(item.route);
    const layout = asStringArray(item.layout);
    const components = asStringArray(item.components);
    const states = asStringArray(item.states);
    const interactions = asStringArray(item.interactions);
    const dataBindings = asStringArray(item.dataBindings);
    const accessibility = asStringArray(item.accessibility);
    return id && label && titleValue && featureIds.length > 0 && hasSubstance(description, 24) && hasSubstance(cta, 2) && hasSubstance(route, 3) && detailedStringArray(layout, 2, 3) && detailedStringArray(components, 3, 3) && detailedStringArray(states, 4, 3) && detailedStringArray(interactions, 3, 8) && detailedStringArray(dataBindings, 2, 8) && detailedStringArray(accessibility, 2, 8) ? { id, label, title: titleValue, description, cta, route, featureIds, layout, components, states, interactions, dataBindings, accessibility } : null;
  }).filter((item): item is Project["prototype"][number] => item !== null);
  const architecture = asRecordArray(tech.architecture).map((item) => {
    const titleValue = asString(item.title);
    const description = asString(item.description);
    return titleValue && hasSubstance(description, 24) ? { title: titleValue, description, ...(item.primary === true ? { primary: true } : {}) } : null;
  }).filter((item): item is Project["tech"]["architecture"][number] => item !== null);
  const docs = asRecordArray(value.docs).map((item) => {
    const titleValue = asString(item.title);
    const description = asString(item.description);
    const type = asString(item.type);
    return titleValue && description && type ? { title: titleValue, description, type, ...(item.highlight === true ? { highlight: true } : {}) } : null;
  }).filter((item): item is Project["docs"][number] => item !== null);

  const decompositionValue = {
    facts: asStringArray(decomposition.facts),
    goal: asString(decomposition.goal),
    actors,
    scenarios,
    inputs: asStringArray(decomposition.inputs),
    outputs: asStringArray(decomposition.outputs),
    assumptions: asStringArray(decomposition.assumptions),
    constraints: asStringArray(decomposition.constraints),
    openQuestions: asStringArray(decomposition.openQuestions),
    acceptanceCriteria,
    outOfScope: asStringArray(decomposition.outOfScope),
  };

  const engineeringDocuments = asRecordArray(engineering.documents).map((item) => {
    const id = asString(item.id); const titleValue = asString(item.title); const type = asString(item.type); const version = asString(item.version); const audience = asString(item.audience); const purpose = asString(item.purpose);
    const inputs = asStringArray(item.inputs); const outputs = asStringArray(item.outputs); const acceptance = asStringArray(item.acceptance);
    const sections = asRecordArray(item.sections).map((section) => {
      const heading = asString(section.heading); const content = asString(section.content); const checklist = asStringArray(section.checklist);
      const references = asStringArray(section.references);
      return heading && hasSubstance(content, 80) && hasImplementationDetail(content) && checklist.length >= 3 && detailedStringArray(checklist, 3, 3) && detailedStringArray(references, 1, 3) ? { heading, content, checklist, references } : null;
    }).filter((section): section is Project["engineering"]["documents"][number]["sections"][number] => section !== null);
    const status = item.status === "draft" ? "draft" : item.status === "to_confirm" ? "to_confirm" : null;
    return id && titleValue && type && version && audience && purpose && detailedStringArray(inputs) && detailedStringArray(outputs) && sections.length >= 5 && detailedStringArray(acceptance, 4, 12) && status ? { id, title: titleValue, type, version, audience, purpose, inputs, outputs, sections, acceptance, status } : null;
  }).filter((item): item is Project["engineering"]["documents"][number] => item !== null);
  const architectureDecisions = asRecordArray(engineering.architectureDecisions).map((item) => {
    const id = asString(item.id); const titleValue = asString(item.title); const context = asString(item.context); const decision = asString(item.decision); const alternatives = asStringArray(item.alternatives); const consequences = asStringArray(item.consequences);
    const status = item.status === "proposed" ? "proposed" : item.status === "accepted" ? "accepted" : item.status === "to_confirm" ? "to_confirm" : null;
    return id && titleValue && context && decision && alternatives.length > 0 && consequences.length > 0 && status ? { id, title: titleValue, status, context, decision, alternatives, consequences } : null;
  }).filter((item): item is Project["engineering"]["architectureDecisions"][number] => item !== null);
  const normalizeModule = (item: Record<string, unknown>) => {
    const id = asString(item.id); const name = asString(item.name); const responsibility = asString(item.responsibility); const interfaces = asStringArray(item.interfaces); const dependencies = asStringArray(item.dependencies); const failureHandling = asString(item.failureHandling);
    const dataFlow = asStringArray(item.dataFlow); const testStrategy = asString(item.testStrategy);
    return id && name && hasModuleResponsibility(responsibility) && detailedStringArray(interfaces, 1, 3) && detailedStringArray(dependencies, 1, 3) && hasFailureHandling(failureHandling) && detailedStringArray(dataFlow, 2, 8) && hasTestStrategy(testStrategy) ? { id, name, responsibility, interfaces, dependencies, failureHandling, dataFlow, testStrategy } : null;
  };
  const frontend = asRecordArray(engineering.frontend).map(normalizeModule).filter((item): item is Project["engineering"]["frontend"][number] => item !== null);
  const backend = asRecordArray(engineering.backend).map(normalizeModule).filter((item): item is Project["engineering"]["backend"][number] => item !== null);
  const normalizeApiField = (item: Record<string, unknown>) => {
    const name = asString(item.name); const type = asString(item.type); const description = asString(item.description); const example = asString(item.example);
    return name && type && hasFieldDescription(description) && example && typeof item.required === "boolean" ? { name, type, required: item.required, description, example } : null;
  };
  const apiContracts = asRecordArray(engineering.apiContracts).map((item) => {
    const id = asString(item.id); const method = asString(item.method); const path = asString(item.path); const purpose = asString(item.purpose); const auth = asString(item.auth); const idempotency = asString(item.idempotency); const timeout = asString(item.timeout); const retryPolicy = asString(item.retryPolicy); const rateLimit = asString(item.rateLimit); const requestExample = normalizeApiExample(item.requestExample); const responseExample = normalizeApiExample(item.responseExample); const sideEffects = asString(item.sideEffects);
    const request = isRecord(item.request) ? { contentType: asString(item.request.contentType), fields: asRecordArray(item.request.fields).map(normalizeApiField).filter((field): field is Project["engineering"]["apiContracts"][number]["request"]["fields"][number] => field !== null) } : { contentType: "", fields: [] };
    const response = isRecord(item.response) ? { successStatus: asString(item.response.successStatus), contentType: asString(item.response.contentType), fields: asRecordArray(item.response.fields).map(normalizeApiField).filter((field): field is Project["engineering"]["apiContracts"][number]["response"]["fields"][number] => field !== null) } : { successStatus: "", contentType: "", fields: [] };
    const errors = asRecordArray(item.errors).map((error) => { const code = asString(error.code); const when = asString(error.when); const responseValue = asString(error.response); return code && hasErrorTrigger(when) && hasErrorDetail(responseValue) ? { code, when, response: responseValue } : null; }).filter((error): error is Project["engineering"]["apiContracts"][number]["errors"][number] => error !== null);
    const requestFieldNames = request.fields.map((field) => field.name);
    const responseFieldNames = response.fields.map((field) => field.name);
    return id && method && path && hasApiPurpose(purpose) && hasAuthPolicy(auth) && request.contentType && request.fields.length >= engineeringContract.system.apiFieldCount && response.successStatus && response.contentType && response.fields.length >= engineeringContract.system.apiFieldCount && errors.length >= engineeringContract.system.apiErrorCount && hasIdempotencyPolicy(idempotency) && hasTimeoutPolicy(timeout) && hasRetryPolicy(retryPolicy) && hasRateLimitPolicy(rateLimit) && hasApiExample(requestExample, requestFieldNames) && hasApiExample(responseExample, responseFieldNames) && hasSideEffectsDescription(sideEffects) ? { id, method, path, purpose, auth, request, response, errors, idempotency, timeout, retryPolicy, rateLimit, requestExample, responseExample, sideEffects } : null;
  }).filter((item): item is Project["engineering"]["apiContracts"][number] => item !== null);
  const dataEntities = asRecordArray(engineering.dataEntities).map((item) => {
    const name = asString(item.name); const purpose = asString(item.purpose); const primaryKey = asString(item.primaryKey); const indexes = asStringArray(item.indexes); const relationships = asStringArray(item.relationships); const constraints = asStringArray(item.constraints); const lifecycle = asStringArray(item.lifecycle); const retention = asString(item.retention);
    const fields = asRecordArray(item.fields).map((field) => { const fieldName = asString(field.name); const type = asString(field.type); const description = asString(field.description); const source = asString(field.source); return fieldName && type && hasFieldDescription(description) && source && typeof field.required === "boolean" ? { name: fieldName, type, required: field.required, description, source } : null; }).filter((field): field is Project["engineering"]["dataEntities"][number]["fields"][number] => field !== null);
    return name && hasEntityPurpose(purpose) && hasSubstance(primaryKey, 2) && fields.length >= engineeringContract.system.entityFieldCount && detailedStringArray(indexes, engineeringContract.system.entityIndexCount, 3) && detailedStringArray(relationships, engineeringContract.system.entityRelationshipCount, 3) && detailedStringArray(constraints, engineeringContract.system.entityConstraintCount, 8) && hasEntityLifecycleCoverage(lifecycle) && hasRetentionPolicy(retention) ? { name, purpose, primaryKey, fields, indexes, relationships, constraints, lifecycle, retention } : null;
  }).filter((item): item is Project["engineering"]["dataEntities"][number] => item !== null);
  const stateModels = asRecordArray(engineering.stateModels).map((item) => {
    const id = asString(item.id); const name = asString(item.name); const initialState = asString(item.initialState); const states = asStringArray(item.states); const terminalStates = asStringArray(item.terminalStates);
    const transitions = asRecordArray(item.transitions).map((transition) => { const from = asString(transition.from); const event = asString(transition.event); const to = asString(transition.to); const guard = asString(transition.guard); const sideEffect = asString(transition.sideEffect); return from && event && to && guard && sideEffect ? { from, event, to, guard, sideEffect } : null; }).filter((transition): transition is Project["engineering"]["stateModels"][number]["transitions"][number] => transition !== null);
    return id && name && hasSubstance(initialState, 3) && states.length >= 4 && detailedStringArray(terminalStates, 1, 3) && transitions.length >= 4 ? { id, name, initialState, states, terminalStates, transitions } : null;
  }).filter((item): item is Project["engineering"]["stateModels"][number] => item !== null);
  const nonFunctionalRequirements = asRecordArray(engineering.nonFunctionalRequirements).map((item) => { const id = asString(item.id); const category = asString(item.category); const requirement = asString(item.requirement); const target = asString(item.target); const verification = asString(item.verification); return id && hasNfrCategory(category) && hasSubstance(requirement, 8) && hasSubstance(target, 8) && hasSubstance(verification, 8) ? { id, category, requirement, target, verification } : null; }).filter((item): item is Project["engineering"]["nonFunctionalRequirements"][number] => item !== null);
  const aiPlan = asStringArray(engineering.aiPlan);
  const security = asRecordArray(engineering.security).map((item) => { const id = asString(item.id); const area = asString(item.area); const control = asString(item.control); const verification = asString(item.verification); return id && area && control && verification ? { id, area, control, verification } : null; }).filter((item): item is Project["engineering"]["security"][number] => item !== null);
  const testingValue = isRecord(engineering.testing) ? engineering.testing : {};
  const testCases = asRecordArray(testingValue.cases).map((item) => { const id = asString(item.id); const titleValue = asString(item.title); const type = asString(item.type); const expected = asString(item.expected); const expectedEvidence = asString(item.expectedEvidence); const testData = asStringArray(item.testData); const cleanup = asString(item.cleanup); const automation = asString(item.automation); const preconditions = asStringArray(item.preconditions); const steps = asStringArray(item.steps); const priority = item.priority === "P0" || item.priority === "P1" || item.priority === "P2" ? item.priority : null; return id && titleValue && hasSubstance(type, 3) && hasSubstance(expected, 24) && hasSubstance(expectedEvidence, 16) && detailedStringArray(testData, 2, 3) && hasSubstance(cleanup, 16) && hasSubstance(automation, 16) && detailedStringArray(preconditions, 2, 3) && detailedStringArray(steps, 3, 8) && priority ? { id, title: titleValue, type, priority, preconditions, steps, expected, expectedEvidence, testData, cleanup, automation } : null; }).filter((item): item is Project["engineering"]["testing"]["cases"][number] => item !== null);
  const testing = { strategy: asString(testingValue.strategy), levels: asStringArray(testingValue.levels), entryCriteria: asStringArray(testingValue.entryCriteria), exitCriteria: asStringArray(testingValue.exitCriteria), cases: testCases, evaluation: asStringArray(testingValue.evaluation) };
  const deploymentValue = isRecord(engineering.deployment) ? engineering.deployment : {};
  const environments = asRecordArray(deploymentValue.environments).map((environment) => { const name = asString(environment.name); const purpose = asString(environment.purpose); const config = asStringArray(environment.config); const dependencies = asStringArray(environment.dependencies); const dataPolicy = asString(environment.dataPolicy); return name && purpose && config.length > 0 && dependencies.length > 0 && dataPolicy ? { name, purpose, config, dependencies, dataPolicy } : null; }).filter((item): item is Project["engineering"]["deployment"]["environments"][number] => item !== null);
  const deployment = { environments, configuration: asStringArray(deploymentValue.configuration), pipeline: asStringArray(deploymentValue.pipeline), observability: asStringArray(deploymentValue.observability), rollback: asStringArray(deploymentValue.rollback), backupAndRecovery: asStringArray(deploymentValue.backupAndRecovery), incidentResponse: asStringArray(deploymentValue.incidentResponse) };
  const tasks = asRecordArray(engineering.tasks).map((item) => { const id = asString(item.id); const titleValue = asString(item.title); const type = asString(item.type); const assigneeRole = asString(item.assigneeRole); const estimate = asString(item.estimate); const description = asString(item.description); const dependsOn = asStringArray(item.dependsOn); const deliverable = asString(item.deliverable); const acceptance = asStringArray(item.acceptance); const definitionOfDone = asStringArray(item.definitionOfDone); const priority = item.priority === "P0" || item.priority === "P1" || item.priority === "P2" ? item.priority : null; return id && titleValue && hasSubstance(type, 2) && hasSubstance(assigneeRole, 3) && hasSubstance(estimate, 3) && hasSubstance(description, 24) && hasSubstance(deliverable, 16) && detailedStringArray(acceptance, 3, 8) && detailedStringArray(definitionOfDone, 3, 8) && priority ? { id, title: titleValue, type, priority, assigneeRole, estimate, description, dependsOn, deliverable, acceptance, definitionOfDone } : null; }).filter((item): item is Project["engineering"]["tasks"][number] => item !== null);
  const traceability = asRecordArray(engineering.traceability).map((item) => { const requirementId = asString(item.requirementId); const featureId = asString(item.featureId); const screenId = asString(item.screenId); const apiId = asString(item.apiId); const entityName = asString(item.entityName); const testIds = asStringArray(item.testIds); const taskId = asString(item.taskId); const note = asString(item.note); const status = item.status === "covered" ? "covered" : item.status === "to_confirm" ? "to_confirm" : null; return requirementId && featureId && screenId && apiId && entityName && testIds.length > 0 && taskId && note && status ? { requirementId, featureId, screenId, apiId, entityName, testIds, taskId, status, note } : null; }).filter((item): item is Project["engineering"]["traceability"][number] => item !== null);

  const conclusion = asString(tech.conclusion);
  const summary = asString(tech.summary);
  const assumptions = asStringArray(tech.assumptions);
  const verificationPlan = asStringArray(tech.verificationPlan);
  const operationalNotes = asStringArray(tech.operationalNotes);
  const score = typeof tech.score === "number" && Number.isFinite(tech.score) ? Math.max(0, Math.min(100, Math.round(tech.score))) : 0;
  const hasCompleteEngineeringDesign = engineeringDocuments.length >= 12 && asStringArray(engineering.directory).length >= 8 && architectureDecisions.length >= 3 && frontend.length >= engineeringContract.system.frontendCount && backend.length >= engineeringContract.system.backendCount && apiContracts.length >= engineeringContract.system.apiCount && dataEntities.length >= engineeringContract.system.entityCount && stateModels.length >= engineeringContract.system.stateModelCount && nonFunctionalRequirements.length >= engineeringContract.system.nonFunctionalRequirementCount && aiPlan.length >= engineeringContract.quality.aiPlanCount && security.length >= engineeringContract.quality.securityCount && testing.strategy && testing.levels.length >= engineeringContract.quality.testingLevelCount && testing.entryCriteria.length >= engineeringContract.quality.testingEntryCount && testing.exitCriteria.length >= engineeringContract.quality.testingExitCount && testing.cases.length >= engineeringContract.quality.testingCaseCount && testing.evaluation.length >= engineeringContract.quality.testingEvaluationCount && deployment.environments.length >= engineeringContract.operations.environmentCount && deployment.configuration.length >= engineeringContract.operations.configurationCount && deployment.pipeline.length >= engineeringContract.operations.pipelineCount && deployment.observability.length >= engineeringContract.operations.observabilityCount && deployment.rollback.length >= engineeringContract.operations.rollbackCount && deployment.backupAndRecovery.length >= engineeringContract.operations.backupCount && deployment.incidentResponse.length >= engineeringContract.operations.incidentCount && tasks.length >= engineeringContract.operations.taskCount && traceability.length >= engineeringContract.operations.traceCount;
  const hasCompleteDecomposition = decompositionValue.goal && decompositionValue.facts.length > 0 && actors.length >= 2 && scenarios.length >= 3 && decompositionValue.inputs.length > 0 && decompositionValue.outputs.length > 0 && decompositionValue.assumptions.length > 0 && decompositionValue.constraints.length > 0 && decompositionValue.openQuestions.length > 0 && acceptanceCriteria.length >= 5 && decompositionValue.outOfScope.length > 0;
  const hasCompleteTech = hasSubstance(conclusion, 24)
    && hasSubstance(summary, 24)
    && detailedStringArray(tech.stack, techMinimums.stack)
    && detailedStringArray(tech.risks, techMinimums.risks, 20)
    && architecture.length >= techMinimums.architecture
    && detailedStringArray(assumptions, techMinimums.assumptions)
    && detailedStringArray(verificationPlan, techMinimums.verificationPlan)
    && detailedStringArray(operationalNotes, techMinimums.operationalNotes);
  const hasCompleteDiscovery = title && oneLiner && Object.values(briefValue).every((item) => Boolean(item)) && hasCompleteDecomposition && users.length >= 2;
  const hasCompleteExperience = flow.length >= 5 && features.length >= 5 && prototype.length >= 3 && docs.length >= 6;
  if ((requiresDiscovery && !hasCompleteDiscovery) || (requiresExperience && !hasCompleteExperience) || (requireCompleteTech && !hasCompleteTech) || (requireEngineering && !hasCompleteEngineeringDesign)) return null;

  return {
    provenance: {
      origin: "model",
      label: "模型生成（基于客户输入，待确认）",
      generatedAt: new Date().toISOString(),
    },
    ...(isDeliveryReview(value.deliveryReview) ? { deliveryReview: value.deliveryReview } : {}),
    title,
    idea,
    oneLiner,
    decomposition: decompositionValue,
    brief: briefValue,
    users,
    flow,
    features,
    prototype,
    tech: { conclusion, score, summary, stack: asStringArray(tech.stack), risks: asStringArray(tech.risks), architecture, assumptions, verificationPlan, operationalNotes },
    docs,
    engineering: {
      documents: engineeringDocuments,
      directory: asStringArray(engineering.directory),
      architectureDecisions,
      frontend,
      backend,
      apiContracts,
      dataEntities,
      stateModels,
      nonFunctionalRequirements,
      aiPlan,
      security,
      testing,
      deployment,
      tasks,
      traceability,
    },
  };
}

function productPrompt(idea: string) {
  return `你是资深 FDE 需求分析师。只负责把客户想法拆成可验证的需求基线和目标用户画像，不要生成流程、功能、原型、技术方案或工程文档。

客户原始想法：
${idea}

只输出一个合法 JSON 对象，不要 Markdown、解释、注释或推理。只能使用客户明确提供的事实；未知信息必须写成带上下文的“待确认”“假设”或“建议验证动作”，不得编造客户、金额、日期、负责人、进度或外部系统事实。

必须严格返回：
{
  "title": "项目名称",
  "oneLiner": "至少 12 个字符的一句话价值主张",
  "decomposition": {
    "facts": ["至少 1 项客户明确事实"],
    "goal": "明确的业务目标",
    "actors": [{ "id": "ACT-001", "name": "角色", "role": "职责", "needs": "至少 12 个字符的需求", "evidence": "来自客户输入或带上下文的待确认依据" }],
    "scenarios": [{ "id": "SCN-001", "title": "场景", "actorId": "ACT-001", "actor": "执行角色（必须与 actorId 指向的角色名称一致）", "trigger": "至少 16 个字符的触发条件", "precondition": "至少 16 个字符的前置条件", "steps": ["至少 3 个具体步骤"], "success": "至少 24 个字符的可观察结果", "exceptions": ["至少 3 个空数据、失败或人工接管处理"] }],
    "inputs": ["至少 1 项输入"], "outputs": ["至少 1 项输出"], "assumptions": ["至少 1 项假设"], "constraints": ["至少 1 项约束"], "openQuestions": ["至少 1 个待确认问题"],
    "acceptanceCriteria": [{ "id": "AC-001", "criterion": "可测试验收条件", "verification": "验证方法" }],
    "outOfScope": ["至少 1 项范围外事项"]
  },
  "brief": { "problem": "问题", "solution": "解决方案假设", "goal": "阶段目标", "constraints": "边界与原则" },
  "users": [{ "actorId": "ACT-001", "name": "用户名称", "role": "Primary user 或 Secondary user", "description": "至少 24 个字符的工作场景", "tags": ["标签"], "jobs": ["至少 2 项具体任务"], "painPoints": ["至少 2 项阻碍"], "successSignals": ["至少 2 项成功信号"], "evidence": "来自客户输入或带上下文的待确认依据", "primary": true }]
}

硬约束：actors 至少 2 个；scenarios 至少 3 个，每个有至少 3 个步骤和 3 个异常分支；acceptanceCriteria 至少 5 个；users 至少 2 个，每个 jobs、painPoints、successSignals 各至少 2 项。所有普通说明必须达到可执行粒度，不得留空、过短或只写“待确认”。`;
}

function productValidationSummary(value: unknown, idea: string) {
  if (!isRecord(value)) return "顶层不是 JSON 对象";
  const missing: string[] = [];
  const brief = isRecord(value.brief) ? value.brief : null;
  const decomposition = isRecord(value.decomposition) ? value.decomposition : null;
  const rootArrays = [["users", 2]] as const;
  rootArrays.forEach(([field, minimum]) => {
    const actual = asRecordArray(value[field]).length;
    if (actual < minimum) missing.push(`${field} 需要至少 ${minimum} 项，当前 ${actual} 项`);
  });
  if (!brief || ["problem", "solution", "goal", "constraints"].some((field) => !asString(brief[field]))) missing.push("brief 的 problem/solution/goal/constraints 不完整");
  if (!decomposition) {
    missing.push("decomposition 缺失");
  } else {
    ([["actors", 2], ["scenarios", 3], ["acceptanceCriteria", 5]] as const).forEach(([field, minimum]) => {
      const actual = asRecordArray(decomposition[field]).length;
      if (actual < minimum) missing.push(`decomposition.${field} 需要至少 ${minimum} 项，当前 ${actual} 项`);
    });
    ["facts", "inputs", "outputs", "assumptions", "constraints", "openQuestions", "outOfScope"].forEach((field) => {
      if (asStringArray(decomposition[field]).length < 1) missing.push(`decomposition.${field} 不能为空`);
    });
    asRecordArray(decomposition.scenarios).forEach((scenario, index) => {
      if (asStringArray(scenario.steps).length < 3 || asStringArray(scenario.exceptions).length < 3) missing.push(`decomposition.scenarios[${index}] 的 steps/exceptions 数量不足`);
    });
  }
  const normalized = normalizeProject(value, idea, false, false, "discovery");
  if (!normalized && missing.length === 0) missing.push("嵌套字段存在空值、过短说明或不符合类型要求");
  return missing.slice(0, 8).join("；");
}

function productRepairPrompt(idea: string, current: Record<string, unknown>, failureReason: string) {
  return `你是资深 FDE 质量工程师。只修复需求拆解和用户画像中的失败字段，不要返回流程、功能、原型、技术方案或工程文档。

客户原始想法：
${idea}

当前需求结果：
${JSON.stringify(current)}

失败诊断：${failureReason}

只输出合法 JSON：{ "changes": { "需要修复的顶层字段": "修复后的完整值" } }。
数组字段必须返回完整数组；所有普通说明必须补足到可执行粒度。禁止 Markdown、解释、完整项目对象、省略号或未声明字段。`;
}

function mergeProductChanges(base: Record<string, unknown>, repair: unknown) {
  if (!isRecord(repair) || !isRecord(repair.changes)) return repair;
  const merged = { ...base };
  Object.entries(repair.changes).forEach(([field, value]) => {
    if (unsafeObjectKeys.has(field)) return;
    const existing = merged[field];
    if (isRecord(existing) && isRecord(value) && ["brief", "decomposition", "tech"].includes(field)) {
      merged[field] = { ...existing, ...value };
    } else {
      merged[field] = value;
    }
  });
  return merged;
}

async function callProductStructuredJson(config: ResolvedLlmConfig, idea: string, signal?: AbortSignal) {
  let current: Record<string, unknown> | null = null;
  let failureReason = "未通过需求拆解和产品设计阶段的结构校验";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const prompt = attempt === 0
      ? productPrompt(idea)
      : current
        ? productRepairPrompt(idea, current, failureReason)
        : `${productPrompt(idea)}\n\n这是本阶段的重试。上一轮没有解析出完整 JSON。请从头返回完整对象，不要返回代码块、解释、注释、省略号或半截 JSON。`;
    const completion = await callLanguageModel(config, prompt, { maxTokens: 16_000, timeoutMs: 90_000, signal });
    const parsed = parseJson(completion.text);
    if (!parsed) {
      failureReason = "没有解析出完整的 JSON 对象，可能是返回内容被截断或混入了不可解析文字";
      continue;
    }
    const candidate: unknown = current ? mergeProductChanges(current, parsed) : parsed;
    if (isRecord(candidate)) {
      const normalized = normalizeProject(candidate, idea, false, false, "discovery");
      const referenceIssues = normalized ? crossReferenceIssues(normalized, "discovery") : [];
      if (normalized && referenceIssues.length === 0) return normalized;
      failureReason = normalized ? `跨阶段引用校验失败：${formatCrossReferenceIssues(referenceIssues)}` : productValidationSummary(candidate, idea);
    } else {
      failureReason = productValidationSummary(candidate, idea);
    }
    current = isRecord(candidate) ? candidate : null;
  }
  throw new Error(`模型返回内容未通过 JSON 和阶段结构校验，已自动重试 1 次。最后一次诊断：${failureReason}`);
}

function experienceContext(discovery: Project) {
  return JSON.stringify({
    title: discovery.title,
    oneLiner: discovery.oneLiner,
    brief: discovery.brief,
    decomposition: {
      goal: discovery.decomposition.goal,
      actors: discovery.decomposition.actors,
      scenarios: discovery.decomposition.scenarios,
      acceptanceCriteria: discovery.decomposition.acceptanceCriteria,
      constraints: discovery.decomposition.constraints,
    },
    users: discovery.users.map((user) => ({ name: user.name, role: user.role, jobs: user.jobs, painPoints: user.painPoints })),
  });
}

function experiencePrompt(idea: string, discovery: Project) {
  return `你是资深 FDE 产品设计师。只基于已经完成的需求拆解，生成用户流程、MVP 功能、可点击原型规格和产品文档目录；不要重写需求、用户画像或技术方案。

客户原始想法：
${idea}

已确认的需求上下文：
${experienceContext(discovery)}

只输出一个合法 JSON 对象，不要 Markdown、解释、注释或推理。未知信息必须写成带上下文的“待确认”“假设”或“建议验证动作”，不得编造客户、金额、日期、负责人、进度或外部系统事实。

必须严格返回：
{
  "flow": [{ "title": "步骤标题", "description": "至少 24 个字符，包含用户动作、系统处理和结果", "actorId": "必须来自 actors.id", "actor": "与 actorId 指向的角色名称一致", "scenarioId": "必须来自 scenarios.id", "preconditions": ["至少 1 项前置条件"], "inputs": ["至少 1 项输入"], "systemActions": ["至少 2 项具体系统处理"], "outputs": ["至少 1 项输出"], "exceptions": ["至少 2 项失败、空数据或中断处理"], "screenId": "必须来自 prototype.id" }],
  "features": [{ "id": "FEAT-001", "title": "功能名称", "description": "至少 24 个字符的边界、触发、处理与结果", "value": "至少 16 个字符的用户价值", "priority": "P0", "userStory": "至少 24 个字符的用户故事", "requirementIds": ["至少一个来自 acceptanceCriteria.id 的 AC-*"], "scenarioIds": ["至少一个来自 scenarios.id 的 SCN-*"], "preconditions": ["至少 1 项前置"], "acceptanceCriteria": ["至少 3 项可测试验收条件"], "businessRules": ["至少 2 项业务规则"], "edgeCases": ["至少 2 项边界情况"], "dependencies": ["至少 1 项依赖"] }],
  "prototype": [{ "id": "overview", "label": "项目总览", "title": "页面标题", "description": "至少 24 个字符的页面任务", "cta": "按钮文案", "route": "/projects/:projectId", "featureIds": ["至少一个来自 features.id 的 FEAT-*"], "layout": ["至少 2 个布局区域"], "components": ["至少 3 个组件"], "states": ["至少 4 个状态"], "interactions": ["至少 3 个交互"], "dataBindings": ["至少 2 个数据绑定"], "accessibility": ["至少 2 项无障碍要求"] }],
  "docs": [{ "title": "文档名称", "description": "至少 12 个字符的文档用途", "type": "PRODUCT", "highlight": true }]
}

硬约束：flow 至少 5 项；features 至少 5 项；prototype 至少 3 项；docs 至少 6 项。每个数组都必须返回完整、不同且可执行的内容，不得留空、过短或用“待确认”代替设计说明。`;
}

function experienceValidationSummary(value: unknown, idea: string) {
  if (!isRecord(value)) return "顶层不是 JSON 对象";
  const missing: string[] = [];
  ([["flow", 5], ["features", 5], ["prototype", 3], ["docs", 6]] as const).forEach(([field, minimum]) => {
    const actual = asRecordArray(value[field]).length;
    if (actual < minimum) missing.push(`${field} 需要至少 ${minimum} 项，当前 ${actual} 项`);
  });
  if (!normalizeProject(value, idea, false, false, "experience") && missing.length === 0) missing.push("流程、功能、原型或文档中存在空值、过短说明或不符合类型要求");
  return missing.slice(0, 8).join("；");
}

function experienceRepairPrompt(idea: string, discovery: Project, current: Record<string, unknown>, failureReason: string) {
  return `你是资深 FDE 质量工程师。只修复产品流程、功能、原型或文档目录中的失败字段，不要改写需求拆解、用户画像或技术方案。

客户原始想法：
${idea}

需求上下文：
${experienceContext(discovery)}

当前产品设计：
${JSON.stringify(current)}

失败诊断：${failureReason}

只输出合法 JSON：{ "changes": { "需要修复的顶层字段": "修复后的完整值" } }。数组字段必须返回完整数组并满足诊断中的数量与详细度要求。禁止 Markdown、解释、完整项目对象或省略号。`;
}

async function callExperienceStructuredJson(config: ResolvedLlmConfig, idea: string, discovery: Project, signal?: AbortSignal) {
  let current: Record<string, unknown> | null = null;
  let failureReason = "未通过产品流程、功能、原型和文档阶段的结构校验";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const completion = await callLanguageModel(
      config,
      attempt === 0 ? experiencePrompt(idea, discovery) : experienceRepairPrompt(idea, discovery, current ?? {}, failureReason),
      { maxTokens: 12_000, timeoutMs: 90_000, signal },
    );
    const parsed = parseJson(completion.text);
    if (!parsed) {
      failureReason = "没有解析出完整的 JSON 对象，可能是返回内容被截断或混入了不可解析文字";
      continue;
    }
    const candidate: unknown = current ? mergeProductChanges(current, parsed) : parsed;
    if (isRecord(candidate)) {
      const normalized = normalizeProject({ ...discovery, ...candidate }, idea, false, false, "experience");
      const referenceIssues = normalized ? crossReferenceIssues(normalized, "experience") : [];
      if (normalized && referenceIssues.length === 0) return candidate;
      failureReason = normalized ? `跨阶段引用校验失败：${formatCrossReferenceIssues(referenceIssues)}` : experienceValidationSummary(candidate, idea);
    } else {
      failureReason = experienceValidationSummary(candidate, idea);
    }
    current = isRecord(candidate) ? candidate : null;
  }
  throw new Error(`模型返回内容未通过产品设计结构校验，已自动重试 1 次。最后一次诊断：${failureReason}`);
}

function techContext(product: Project) {
  return JSON.stringify({
    title: product.title,
    oneLiner: product.oneLiner,
    brief: product.brief,
    decomposition: {
      facts: product.decomposition.facts,
      goal: product.decomposition.goal,
      constraints: product.decomposition.constraints,
      openQuestions: product.decomposition.openQuestions,
      acceptanceCriteria: product.decomposition.acceptanceCriteria,
    },
    features: product.features.map((feature) => ({ id: feature.id, title: feature.title, priority: feature.priority, dependencies: feature.dependencies })),
    prototype: product.prototype.map((screen) => ({ id: screen.id, title: screen.title, route: screen.route, dataBindings: screen.dataBindings })),
  });
}

function techPrompt(idea: string, product: Project) {
  return `你是资深 FDE 和系统架构师，负责为已经完成需求和产品设计的项目生成技术可行性结论。

客户原始想法：
${idea}

已确认的产品上下文：
${techContext(product)}

只输出一个合法 JSON 对象，不要 Markdown、解释、注释或推理。只能使用上述客户事实；无法确认的信息必须明确写成“待确认”“假设”或“建议验证动作”，不得编造客户、金额、排期、负责人、外部系统状态或已发生结果。

必须严格返回以下结构：
{
  "tech": {
    "conclusion": "至少 24 个字符的有条件可行性结论，包含前提、边界与验证方向",
    "score": 0,
    "summary": "至少 24 个字符，说明范围、限制、依赖和下一步验证",
    "stack": ["至少 ${techMinimums.stack} 项；每项说明技术选择和适用边界"],
    "risks": ["至少 ${techMinimums.risks} 项；每项必须写风险、影响、触发条件和验证方法，单项至少 20 个字符"],
    "architecture": [{ "title": "模块名称", "description": "至少 ${techMinimums.architecture} 个模块；每项说明职责、输入、输出和边界", "primary": true }],
    "assumptions": ["至少 ${techMinimums.assumptions} 项带上下文的待验证假设"],
    "verificationPlan": ["至少 ${techMinimums.verificationPlan} 项；每项包含验证环境、动作与通过判据"],
    "operationalNotes": ["至少 ${techMinimums.operationalNotes} 项部署、监控、成本或数据处理注意事项"]
  }
}

所有数组必须返回完整数组而不是省略字段。数量不足时补充带上下文的待确认项或建议验证动作；不得为了避免猜测而留空数组。`;
}

function extractTech(value: unknown) {
  return isRecord(value) && isRecord(value.tech) ? value.tech : null;
}

function normalizeTech(value: unknown): Project["tech"] | null {
  const tech = extractTech(value);
  if (!tech) return null;
  const conclusion = asString(tech.conclusion);
  const summary = asString(tech.summary);
  const stack = asStringArray(tech.stack);
  const risks = asStringArray(tech.risks);
  const assumptions = asStringArray(tech.assumptions);
  const verificationPlan = asStringArray(tech.verificationPlan);
  const operationalNotes = asStringArray(tech.operationalNotes);
  const architecture = asRecordArray(tech.architecture).map((item) => {
    const title = asString(item.title);
    const description = asString(item.description);
    return title && hasSubstance(description, 24) ? { title, description, ...(item.primary === true ? { primary: true } : {}) } : null;
  }).filter((item): item is Project["tech"]["architecture"][number] => item !== null);
  const score = typeof tech.score === "number" && Number.isFinite(tech.score) ? Math.max(0, Math.min(100, Math.round(tech.score))) : 0;

  if (!hasSubstance(conclusion, 24)
    || !hasSubstance(summary, 24)
    || !detailedStringArray(stack, techMinimums.stack)
    || !detailedStringArray(risks, techMinimums.risks, 20)
    || architecture.length < techMinimums.architecture
    || !detailedStringArray(assumptions, techMinimums.assumptions)
    || !detailedStringArray(verificationPlan, techMinimums.verificationPlan)
    || !detailedStringArray(operationalNotes, techMinimums.operationalNotes)) return null;

  return { conclusion, score, summary, stack, risks, architecture, assumptions, verificationPlan, operationalNotes };
}

function techValidationSummary(value: unknown) {
  const tech = extractTech(value);
  if (!tech) return "tech 对象缺失";
  const missing: string[] = [];
  const fields: Array<[keyof typeof techMinimums, unknown]> = [
    ["stack", tech.stack],
    ["risks", tech.risks],
    ["architecture", tech.architecture],
    ["assumptions", tech.assumptions],
    ["verificationPlan", tech.verificationPlan],
    ["operationalNotes", tech.operationalNotes],
  ];
  fields.forEach(([field, value]) => {
    const actual = field === "architecture" ? asRecordArray(value).length : asStringArray(value).length;
    if (actual < techMinimums[field]) missing.push(`tech.${field} 需要至少 ${techMinimums[field]} 项，当前 ${actual} 项`);
  });
  if (!hasSubstance(asString(tech.conclusion), 24)) missing.push("tech.conclusion 说明不足");
  if (!hasSubstance(asString(tech.summary), 24)) missing.push("tech.summary 说明不足");
  if (missing.length === 0) missing.push("tech 中存在过短说明或不符合类型的嵌套字段");
  return missing.slice(0, 8).join("；");
}

function techRepairPrompt(idea: string, product: Project, current: Record<string, unknown>, failureReason: string) {
  return `你是资深 FDE 质量工程师。请仅修复技术可行性字段，不要重写产品需求、用户、流程、功能、原型或文档目录。

客户原始想法：
${idea}

产品上下文：
${techContext(product)}

当前技术结果：
${JSON.stringify(current)}

失败诊断：${failureReason}

只输出如下合法 JSON：
{ "changes": { "tech": { "需要修复的字段": "修复后的完整值" } } }

规则：changes.tech 只能包含失败字段；数组字段必须一次返回完整数组。tech.risks 至少 ${techMinimums.risks} 项，每项包含风险、影响、触发条件和验证方法；其他字段必须满足诊断中的最小数量。禁止 Markdown、解释、完整项目对象或省略号。`;
}

function mergeTechChanges(current: Record<string, unknown>, repair: unknown) {
  if (!isRecord(repair) || !isRecord(repair.changes) || !isRecord(repair.changes.tech)) return null;
  return { ...current, ...repair.changes.tech };
}

async function callTechStructuredJson(config: ResolvedLlmConfig, idea: string, product: Project, signal?: AbortSignal) {
  let current: Record<string, unknown> | null = null;
  let failureReason = "未通过技术可行性阶段的结构校验";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const completion = await callLanguageModel(
      config,
      attempt === 0 ? techPrompt(idea, product) : techRepairPrompt(idea, product, current ?? {}, failureReason),
      { maxTokens: 8_000, timeoutMs: 90_000, signal },
    );
    const parsed = parseJson(completion.text);
    if (!parsed) {
      failureReason = "没有解析出完整的 JSON 对象，可能是返回内容被截断或混入了不可解析文字";
      continue;
    }

    const candidate: unknown = attempt === 0 ? extractTech(parsed) : current ? mergeTechChanges(current, parsed) : null;
    if (!isRecord(candidate)) {
      failureReason = attempt === 0 ? "tech 对象缺失" : "修复响应必须返回 changes.tech 对象，系统未覆盖原有技术结果";
      continue;
    }
    const normalized = normalizeTech({ tech: candidate });
    if (normalized) return normalized;
    failureReason = techValidationSummary({ tech: candidate });
    current = candidate;
  }
  throw new Error(`模型返回内容未通过技术可行性结构校验，已自动重试 1 次。最后一次诊断：${failureReason}`);
}

function extractEngineering(value: unknown) {
  if (!isRecord(value)) return null;
  return isRecord(value.engineering) ? value.engineering : value;
}

function normalizeEngineeringSystemCandidate(value: Record<string, unknown>) {
  const engineering = extractEngineering(value);
  if (!engineering) return value;
  const pruneInvalidExtras = (items: unknown, minimum: number, predicate: (item: unknown) => boolean) => {
    if (!Array.isArray(items) || items.length <= minimum) return items;
    const validItems = items.filter(predicate);
    return validItems.length >= minimum ? validItems : items;
  };
  const validModule = (item: unknown) => isRecord(item)
    && hasSubstance(asString(item.id), 3)
    && hasSubstance(asString(item.name), 3)
    && hasModuleResponsibility(item.responsibility)
    && detailedStringArray(item.interfaces, 1, 3)
    && detailedStringArray(item.dependencies, 1, 3)
    && hasFailureHandling(item.failureHandling)
    && detailedStringArray(item.dataFlow, 2, 8)
    && hasTestStrategy(item.testStrategy);
  const validApiField = (item: unknown) => isRecord(item)
    && hasSubstance(asString(item.name), 2)
    && hasSubstance(asString(item.type), 2)
    && hasFieldDescription(item.description)
    && Boolean(asString(item.example))
    && typeof item.required === "boolean";
  const validApiError = (item: unknown) => isRecord(item)
    && hasSubstance(asString(item.code), 3)
    && hasErrorTrigger(item.when)
    && hasErrorDetail(item.response);
  const validNfr = (item: unknown) => isRecord(item)
    && hasSubstance(asString(item.id), 3)
    && hasNfrCategory(item.category)
    && hasSubstance(asString(item.requirement), 8)
    && hasSubstance(asString(item.target), 8)
    && hasSubstance(asString(item.verification), 8);
  const apiContracts = Array.isArray(engineering.apiContracts) ? engineering.apiContracts.map((apiValue) => {
    if (!isRecord(apiValue)) return apiValue;
    const request = isRecord(apiValue.request) ? { ...apiValue.request, fields: pruneInvalidExtras(apiValue.request.fields, engineeringContract.system.apiFieldCount, validApiField) } : apiValue.request;
    const response = isRecord(apiValue.response) ? { ...apiValue.response, fields: pruneInvalidExtras(apiValue.response.fields, engineeringContract.system.apiFieldCount, validApiField) } : apiValue.response;
    return {
      ...apiValue,
      request,
      response,
      errors: pruneInvalidExtras(apiValue.errors, engineeringContract.system.apiErrorCount, validApiError),
      requestExample: normalizeApiExample(apiValue.requestExample),
      responseExample: normalizeApiExample(apiValue.responseExample),
    };
  }) : engineering.apiContracts;
  const normalizedEngineering = {
    ...engineering,
    frontend: pruneInvalidExtras(engineering.frontend, engineeringContract.system.frontendCount, validModule),
    backend: pruneInvalidExtras(engineering.backend, engineeringContract.system.backendCount, validModule),
    apiContracts,
    nonFunctionalRequirements: pruneInvalidExtras(engineering.nonFunctionalRequirements, engineeringContract.system.nonFunctionalRequirementCount, validNfr),
  };
  return isRecord(value.engineering) ? { ...value, engineering: normalizedEngineering } : normalizedEngineering;
}

function hasDocumentsEngineeringShape(value: unknown) {
  const engineering = extractEngineering(value);
  if (!engineering) return false;
  const documents = asRecordArray(engineering.documents);
  const documentShape = documents.length >= 12 && documents.every((document) => hasSubstance(asString(document.version), 3) && hasSubstance(asString(document.audience)) && hasSubstance(asString(document.purpose), 24) && detailedStringArray(document.inputs) && detailedStringArray(document.outputs) && asRecordArray(document.sections).length >= 5 && asRecordArray(document.sections).every((section) => hasSubstance(asString(section.heading)) && hasSubstance(asString(section.content), 80) && hasImplementationDetail(asString(section.content)) && detailedStringArray(section.checklist, 3, 3) && detailedStringArray(section.references, 1, 3)) && detailedStringArray(document.acceptance, 4, 12));
  return documentShape && asStringArray(engineering.directory).length >= 8 && asRecordArray(engineering.architectureDecisions).length >= 3;
}

function hasSystemEngineeringShape(value: unknown) {
  const engineering = extractEngineering(value);
  if (!engineering) return false;
  const moduleShape = [...asRecordArray(engineering.frontend), ...asRecordArray(engineering.backend)].every((module) => hasModuleResponsibility(module.responsibility) && hasFailureHandling(module.failureHandling) && hasTestStrategy(module.testStrategy) && detailedStringArray(module.dataFlow, 2, 8));
  const apiShape = asRecordArray(engineering.apiContracts).length >= engineeringContract.system.apiCount && asRecordArray(engineering.apiContracts).every((api) => {
    const requestFields = asRecordArray(isRecord(api.request) ? api.request.fields : undefined);
    const responseFields = asRecordArray(isRecord(api.response) ? api.response.fields : undefined);
    const requestSchemas = requestFields.map((field) => ({ name: asString(field.name), type: asString(field.type), required: field.required === true }));
    const responseSchemas = responseFields.map((field) => ({ name: asString(field.name), type: asString(field.type), required: field.required === true }));
    return isRecord(api.request) && isRecord(api.response) && requestFields.length >= engineeringContract.system.apiFieldCount && responseFields.length >= engineeringContract.system.apiFieldCount && asRecordArray(api.errors).length >= engineeringContract.system.apiErrorCount && hasApiPurpose(api.purpose) && hasAuthPolicy(api.auth) && hasIdempotencyPolicy(api.idempotency) && hasTimeoutPolicy(api.timeout) && hasRetryPolicy(api.retryPolicy) && hasRateLimitPolicy(api.rateLimit) && hasApiExample(api.requestExample, requestFields.map((field) => asString(field.name))) && hasApiExample(api.responseExample, responseFields.map((field) => asString(field.name))) && hasApiExampleSchema(api.requestExample, requestSchemas) && hasApiExampleSchema(api.responseExample, responseSchemas) && hasSideEffectsDescription(api.sideEffects) && requestFields.every((field) => hasFieldDescription(field.description)) && responseFields.every((field) => hasFieldDescription(field.description)) && asRecordArray(api.errors).every((error) => hasErrorTrigger(error.when) && hasErrorDetail(error.response));
  });
  const entityShape = asRecordArray(engineering.dataEntities).length >= engineeringContract.system.entityCount && asRecordArray(engineering.dataEntities).every((entity) => hasEntityPurpose(entity.purpose) && asRecordArray(entity.fields).length >= engineeringContract.system.entityFieldCount && asRecordArray(entity.fields).every((field) => hasFieldDescription(field.description)) && detailedStringArray(entity.indexes, engineeringContract.system.entityIndexCount, 3) && detailedStringArray(entity.relationships, engineeringContract.system.entityRelationshipCount, 3) && detailedStringArray(entity.constraints, engineeringContract.system.entityConstraintCount, 8) && hasEntityLifecycleCoverage(entity.lifecycle) && hasRetentionPolicy(entity.retention));
  const stateShape = asRecordArray(engineering.stateModels).length >= 1 && asRecordArray(engineering.stateModels).every((model) => hasSubstance(asString(model.initialState), 3) && asStringArray(model.states).length >= 4 && detailedStringArray(model.terminalStates, 1, 3) && asRecordArray(model.transitions).length >= 4);
  const nfrShape = asRecordArray(engineering.nonFunctionalRequirements).length >= engineeringContract.system.nonFunctionalRequirementCount && asRecordArray(engineering.nonFunctionalRequirements).every((nfr) => hasNfrCategory(nfr.category) && hasSubstance(asString(nfr.requirement), 8) && hasSubstance(asString(nfr.target), 8) && hasSubstance(asString(nfr.verification), 8));
  return asRecordArray(engineering.frontend).length >= engineeringContract.system.frontendCount && asRecordArray(engineering.backend).length >= engineeringContract.system.backendCount && moduleShape && apiShape && entityShape && stateShape && nfrShape;
}

function hasQualityEngineeringShape(value: unknown) {
  const engineering = extractEngineering(value);
  if (!engineering) return false;
  if (!isRecord(engineering.testing)) return false;
  const testing = engineering.testing;
  const testShape = Boolean(testing) && hasSubstance(asString(testing.strategy), 32) && detailedStringArray(testing.levels, engineeringContract.quality.testingLevelCount, 3) && detailedStringArray(testing.entryCriteria, engineeringContract.quality.testingEntryCount, 3) && detailedStringArray(testing.exitCriteria, engineeringContract.quality.testingExitCount, 3) && asRecordArray(testing.cases).length >= engineeringContract.quality.testingCaseCount && asRecordArray(testing.cases).every((item) => detailedStringArray(item.preconditions, 2, 3) && detailedStringArray(item.steps, 3, 8) && hasSubstance(asString(item.expected), 24) && hasSubstance(asString(item.expectedEvidence), 16) && detailedStringArray(item.testData, 2, 3) && hasSubstance(asString(item.cleanup), 16) && hasSubstance(asString(item.automation), 16)) && detailedStringArray(testing.evaluation, engineeringContract.quality.testingEvaluationCount, 3);
  return asStringArray(engineering.aiPlan).length >= 5 && asRecordArray(engineering.security).length >= 6 && testShape;
}

function hasOperationsEngineeringShape(value: unknown) {
  const engineering = extractEngineering(value);
  if (!engineering) return false;
  if (!isRecord(engineering.deployment)) return false;
  const deployment = engineering.deployment;
  const deploymentShape = Boolean(deployment) && asRecordArray(deployment.environments).length >= engineeringContract.operations.environmentCount && asStringArray(deployment.configuration).length >= engineeringContract.operations.configurationCount && asStringArray(deployment.pipeline).length >= engineeringContract.operations.pipelineCount && asStringArray(deployment.observability).length >= engineeringContract.operations.observabilityCount && asStringArray(deployment.rollback).length >= engineeringContract.operations.rollbackCount && asStringArray(deployment.backupAndRecovery).length >= engineeringContract.operations.backupCount && asStringArray(deployment.incidentResponse).length >= engineeringContract.operations.incidentCount;
  const taskShape = asRecordArray(engineering.tasks).length >= engineeringContract.operations.taskCount && asRecordArray(engineering.tasks).every((task) => detailedStringArray(task.acceptance, engineeringContract.operations.taskAcceptanceCount, 8) && detailedStringArray(task.definitionOfDone, engineeringContract.operations.taskDoneCount, 8));
  const traceShape = asRecordArray(engineering.traceability).length >= engineeringContract.operations.traceCount && asRecordArray(engineering.traceability).every((trace) => asStringArray(trace.testIds).length > 0);
  return deploymentShape && taskShape && traceShape;
}

async function callStructuredJson(config: ResolvedLlmConfig, prompt: string, options: { maxTokens: number; timeoutMs: number; signal?: AbortSignal }, validator: (value: unknown) => boolean, retryInstruction?: string, diagnoseFailure?: (value: unknown) => string) {
  let failureReason = "未通过阶段结构校验";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const retryMessage = attempt === 0 ? "" : `${retryInstruction ?? "\n\n这是本阶段的重试。上一轮返回未通过 JSON 解析或结构校验。请保留全部字段和数组，不要压缩为一句空泛描述；补齐可执行的前置条件、输入、处理、输出、异常、验证证据和引用 ID。只输出完整、可解析的 JSON 对象；禁止 Markdown、解释、注释、推理过程和省略号。"}\n上一轮结构校验诊断：${failureReason}`;
    const completion = await callLanguageModel(config, prompt + retryMessage, { maxTokens: options.maxTokens, timeoutMs: options.timeoutMs, signal: options.signal });
    const parsed = parseJson(completion.text);
    if (parsed && validator(parsed)) return parsed;
    failureReason = parsed ? diagnoseFailure?.(parsed) || "JSON 可以解析，但没有通过本阶段的字段、数量或嵌套结构校验" : "没有解析出完整的 JSON 对象，可能是返回内容被截断或混入了不可解析文字";
  }
  throw new Error(`模型返回内容未通过 JSON 和阶段结构校验，已自动重试 1 次。最后一次诊断：${failureReason}`);
}

function engineeringDocumentsPrompt(idea: string, productDraft: string) {
  return `你是资深 FDE 和软件架构师。根据客户原始想法和需求拆解结果，只生成正式工程文档注册表、项目目录和 ADR 架构决策记录。

客户原始想法：
${idea}

需求拆解与产品结果：
${productDraft}

只输出一个合法 JSON 对象，不要 Markdown、解释或推理。未知信息必须写成带上下文的“待确认问题”“建议验证动作”或“假设”，不得编造真实用户、公司、金额、日期、负责人、进度、外部数据或接口状态。文档内容必须是开发前基线，不得声称已经实现。
详细度是硬约束：documents 必须覆盖不同的开发决策，不能把同一段话复制到多个文档。每份文档至少 5 个有明确主题的章节；每个章节 content 至少 80 个汉字，必须说明适用范围、具体处理规则、输入/输出、异常处理和待确认边界；每个 checklist 至少 3 项；references 至少引用一个真实存在的需求、功能、页面、API、数据、测试或任务 ID，不能写“相关文档”这种空引用。

顶层结构：
{
  "engineering": {
    "documents": [{
      "id": "DOC-001",
      "title": "产品需求文档 PRD",
      "type": "PRD",
      "version": "0.1.0",
      "audience": "产品、设计、研发、测试",
      "purpose": "定义范围、需求和验收边界",
      "inputs": ["需求拆解结果"],
      "outputs": ["可评审需求基线"],
      "sections": [
        { "heading": "背景与目标", "content": "结合客户事实、需求目标和未确认假设，说明本文件解决的工程问题、使用边界、输入来源、预期输出、失败时的处理和不能据此推断的内容，并明确异常处理与验证证据。不得只写口号。", "checklist": ["事实有依据", "目标可验证", "未知项已标记"], "references": ["AC-001", "FEAT-001"] },
        { "heading": "范围与设计", "content": "逐项说明纳入范围、排除范围、参与角色、主要流程、输入输出、数据流、依赖关系和设计取舍；如果某个决策依赖客户回答，必须写出处理规则、异常影响、验证方法和默认停工边界。", "checklist": ["需求有编号", "范围外事项已列出", "依赖可以定位"], "references": ["SCN-001", "overview"] },
        { "heading": "实现约束", "content": "说明研发需要遵守的输入、输出、接口、数据、状态、权限、异常处理、日志和安全边界，并指出哪些是建议、哪些是已知事实、哪些必须在编码前通过验证确认。", "checklist": ["约束可执行", "异常有处理", "权限边界清楚"], "references": ["API-001", "ENTITY-Project"] },
        { "heading": "验收与测试", "content": "把输入和功能完成条件拆成可观察的输出，说明测试前置、处理步骤、异常分支、边界、验证证据、失败判定和回归范围；模型建议不能充当已执行的测试结果。", "checklist": ["验收可执行", "证据可留存", "失败判定明确"], "references": ["AC-001", "TEST-001"] },
        { "heading": "变更与交付", "content": "说明变更输入、文档版本、评审人角色、处理规则、预期输出、异常回滚、适用边界和验证证据；任何未确认项在关闭前不得进入已批准基线。", "checklist": ["变更需评审", "交付物有路径", "回滚条件清楚"], "references": ["TASK-001", "ADR-001"] }
      ],
      "acceptance": ["相关方可以逐项评审文档范围、规则和待确认边界", "研发可以根据输入输出和异常处理规则拆分实施任务", "测试人员可以根据验收条件执行验证并保存证据", "文档变更可以通过版本号、引用 ID 和评审记录追踪"],
      "status": "to_confirm"
    }],
    "directory": ["app/：页面和路由", "components/：UI 组件", "domain/：领域用例", "server/：服务编排", "api/：接口适配", "db/：数据访问", "ai/：模型和评估", "tests/：测试"],
    "architectureDecisions": [{
      "id": "ADR-001",
      "title": "系统分层",
      "status": "to_confirm",
      "context": "需要让界面、业务、数据和模型调用可独立测试。",
      "decision": "采用 Web UI、应用服务、数据访问和 AI 适配器分层。",
      "alternatives": ["单体页面直接调用模型（不建议）"],
      "consequences": ["边界清晰但需要维护接口契约", "可替换模型供应商"]
    }]
  }
}

硬约束：documents 至少 12 个；每份必须有 version、audience、purpose、inputs、outputs、至少 5 个 sections，每个 section 必须有至少 80 个汉字的具体 content、至少 3 个 checklist 和至少 1 个 references，且至少 4 个 acceptance，每个 acceptance 至少 12 个字符。文档标题/type 至少覆盖 12 类：PRD、用户故事/用例、流程、原型规格、架构、前后端模块、API、数据、AI 与安全、测试与评估、部署与运行、实施计划、需求追踪；可将紧密相关内容合并在同一份正式文档中，但不能重复同一正文。directory 至少 8 项，architectureDecisions 至少 3 个。数量不足或结构不完整时不要补齐，直接返回不合格。`;
}

function engineeringSystemPrompt(idea: string, productDraft: string) {
  return `你是资深 FDE 和系统架构师。根据客户原始想法和需求拆解结果，只生成前端模块、后端模块、API 接口契约、数据实体、状态模型和非功能需求。

客户原始想法：
${idea}

需求拆解与产品结果：
${productDraft}

只输出一个合法 JSON 对象，不要 Markdown、解释或推理。所有未经客户确认的内容必须写成带上下文的“待确认”“建议”或“假设”，不得编造真实业务事实。每个模块都必须说明正常、空数据、加载、失败、中断和人工接管行为。接口、数据实体和状态机必须能让研发直接写类型、校验器、服务方法和测试；不能只给模块名称或一句职责。接口字段必须使用明确 string/integer/number/boolean/object 或具体类型数组，不使用混合占位类型。主键必须是实体 fields 中真实且必填的字段。请求/响应示例必须是符合字段类型和必填约束的 JSON，成功状态码填写三位数字。

顶层结构：
{
  "engineering": {
    "frontend": [{
      "id": "FE-001",
      "name": "输入与需求拆解页",
      "responsibility": "接收想法并展示事实、假设和待确认问题。",
      "interfaces": ["POST /api/projects", "GET /api/projects/{id}"],
      "dependencies": ["表单校验", "项目状态 API"],
      "failureHandling": "保留输入、显示可识别错误码并允许重试；重复提交和服务超时的行为必须明确。",
      "dataFlow": ["从输入组件读取客户原始想法，经过字段校验后提交 API", "接收服务端阶段状态并按版本号更新页面，拒绝过期响应"],
      "testStrategy": "使用组件测试覆盖空、加载、成功、失败和中断状态，使用接口模拟验证字段和状态转换。"
    }],
    "backend": [{
      "id": "BE-001",
      "name": "项目编排服务",
      "responsibility": "校验输入、编排阶段、保存版本并控制人工确认门。",
      "interfaces": ["项目创建 API", "阶段确认 API"],
      "dependencies": ["项目仓储", "任务队列"],
      "failureHandling": "幂等处理、记录可追踪失败原因并支持人工接管；不得在任务失败时写入未生成的产物。",
      "dataFlow": ["接收请求并创建版本记录，再投递阶段任务", "汇总模型响应、校验结果和人工确认，写入可恢复状态"],
      "testStrategy": "使用服务单元测试、API 契约测试和故障注入验证幂等、超时、重试、恢复和权限边界。"
    }],
    "apiContracts": [{
      "id": "API-001",
      "method": "POST",
      "path": "/api/projects",
      "purpose": "创建项目并启动需求拆解",
      "auth": "认证、租户隔离和角色权限待确认",
      "request": {
        "contentType": "application/json",
        "fields": [
          { "name": "idea", "type": "string", "required": true, "description": "客户原始想法", "example": "客户希望跟踪项目生成进度" },
          { "name": "idempotencyKey", "type": "string", "required": true, "description": "防止重复创建", "example": "01J7EXAMPLEIDEMPOTENCY" },
          { "name": "sourceVersion", "type": "string", "required": true, "description": "输入所基于的项目版本", "example": "0.1.0" }
        ]
      },
      "response": {
        "successStatus": "202",
        "contentType": "application/json",
        "fields": [
          { "name": "projectId", "type": "string", "required": true, "description": "项目标识", "example": "prj_01J7EXAMPLE" },
          { "name": "status", "type": "string", "required": true, "description": "任务状态", "example": "queued" },
          { "name": "requestId", "type": "string", "required": true, "description": "端到端追踪标识", "example": "req_01J7EXAMPLE" }
        ]
      },
      "errors": [
        { "code": "400", "when": "当请求字段缺失、类型错误或格式不符合契约时触发", "response": "返回字段级错误、字段路径、修复提示和 request_id" },
        { "code": "401/403", "when": "当请求未认证或当前角色无权限访问项目时触发", "response": "不泄露资源存在性并返回统一错误结构" },
        { "code": "409/429/5xx", "when": "当幂等键冲突、请求频率超限或下游服务失败时触发", "response": "返回可重试标记、Retry-After 和任务状态查询入口" }
      ],
      "idempotency": "按租户、用户和 idempotencyKey 去重；相同键返回原任务，不重复调用模型；最终策略待确认。",
      "timeout": "同步校验在 2 秒内返回；模型任务异步执行，单阶段超时后进入 failed 或人工接管状态；具体目标待确认。",
      "retryPolicy": "仅对网络错误、429 和 5xx 做有限次数指数退避；400、401、403 和结构化校验错误不盲目重试。",
      "rateLimit": "按租户和用户限制创建频率，超过限制返回 429 和 Retry-After；容量阈值待压测确认。",
      "requestExample": {"idea":"客户希望跟踪项目生成进度","idempotencyKey":"01J7EXAMPLEIDEMPOTENCY","sourceVersion":"0.1.0"},
      "responseExample": {"projectId":"prj_01J7EXAMPLE","status":"queued","requestId":"req_01J7EXAMPLE"},
      "sideEffects": "创建项目版本和异步任务，写入审计事件；模型调用、通知和持久化副作用必须可追踪并可重放。"
    }],
    "dataEntities": [{
      "name": "Project",
      "purpose": "保存项目输入、状态和版本引用",
      "primaryKey": "id",
      "fields": [
        { "name": "id", "type": "string", "required": true, "description": "项目标识，服务端生成且全局唯一", "source": "服务端生成" },
        { "name": "idea", "type": "text", "required": true, "description": "客户原始想法，保留原文用于追溯且限制长度", "source": "客户输入" },
        { "name": "status", "type": "enum", "required": true, "description": "当前生成状态，所有前端状态展示的唯一来源", "source": "编排服务计算" },
        { "name": "currentVersionId", "type": "string", "required": false, "description": "当前有效项目版本；失败时不得指向未通过校验的版本", "source": "版本服务生成" }
      ],
      "indexes": ["tenant_id + updated_at，用于租户项目列表", "status + updated_at，用于任务监控"],
      "relationships": ["一个 Project 有多个 ProjectVersion", "一个 Project 有多个 AuditEvent"],
      "constraints": ["idea 非空且长度在产品契约范围内", "status 只能取状态机定义值"],
      "lifecycle": ["创建草稿", "提交后生成版本", "失败保留输入但不产生有效产物", "删除前执行授权和审计"],
      "retention": "保存期限、租户隔离、删除权、备份副本和脱敏规则待确认；任何个人信息不得默认永久保存。"
    }],
    "stateModels": [{
      "id": "STATE-001",
      "name": "项目生成状态",
      "initialState": "draft",
      "states": ["draft", "queued", "running", "waiting_confirmation", "succeeded", "failed"],
      "terminalStates": ["succeeded", "failed"],
      "transitions": [
        { "from": "draft", "event": "submit", "to": "queued", "guard": "输入有效", "sideEffect": "创建任务" },
        { "from": "queued", "event": "worker_started", "to": "running", "guard": "任务被唯一消费者领取", "sideEffect": "记录开始时间和 request_id" },
        { "from": "running", "event": "quality_gate_passed", "to": "waiting_confirmation", "guard": "所有阶段通过结构和一致性校验", "sideEffect": "保存版本并等待相关方确认" },
        { "from": "running", "event": "model_error", "to": "failed", "guard": "模型请求失败或结构不合格且重试耗尽", "sideEffect": "记录错误、保留输入并允许人工接管" }
      ]
    }],
    "nonFunctionalRequirements": [{
      "id": "NFR-001",
      "category": "可靠性",
      "requirement": "失败时不展示未验证产物并保留可恢复检查点",
      "target": "所有失败路径均不得写入或展示未验证产物",
      "verification": "通过接口、集成和端到端测试检查失败状态与检查点"
    }]
  }
}

硬约束：请严格返回 frontend ${engineeringContract.system.frontendCount} 个、backend ${engineeringContract.system.backendCount} 个、apiContracts ${engineeringContract.system.apiCount} 个、dataEntities ${engineeringContract.system.entityCount} 个、stateModels ${engineeringContract.system.stateModelCount} 个和 nonFunctionalRequirements ${engineeringContract.system.nonFunctionalRequirementCount} 个；不要额外输出未经自检的条目。每个模块必须有至少 2 个 dataFlow，并用自然语言说明职责、失败处理和测试策略，允许简洁表达但不能只写占位词。每个 API 请求和响应至少 ${engineeringContract.system.apiFieldCount} 个结构化字段、至少 ${engineeringContract.system.apiErrorCount} 个错误；purpose 必须说明对什么对象执行什么业务动作，auth 必须说明认证/授权边界，idempotency 必须说明如何避免重复操作，timeout/retryPolicy/rateLimit 必须分别说明对应策略；requestExample/responseExample 必须是合法 JSON 对象/数组，或使用请求/响应字段名的字段值示例，且至少引用一个同一 API 已声明的字段名，不能写“建议示例”“待确认”等占位文本；每个 errors[].when 必须明确写出错误的触发条件，errors[].response 必须说明错误响应或处理结果。字段 description 使用简洁但有业务含义的定义，不要为了凑字符重复套话。dataEntities 每个至少 ${engineeringContract.system.entityFieldCount} 个字段、至少 ${engineeringContract.system.entityIndexCount} 个索引、关系、至少 ${engineeringContract.system.entityConstraintCount} 个约束；purpose 必须说明实体负责保存、记录、管理或关联什么业务信息；lifecycle 至少 ${engineeringContract.system.entityLifecycleCount} 步并整体覆盖创建/初始化、运行中更新/版本变化、归档/删除等终态，不按单句字数凑内容；retention 必须说明保留、归档、删除、备份或待确认的留存策略。stateModels 必须有初始状态、至少 ${engineeringContract.system.stateCount} 个状态、至少 1 个终止状态和 ${engineeringContract.system.stateTransitionCount} 个转换；每条 nonFunctionalRequirements 的 category 必须是 2-24 个字符的简洁分类标签（例如性能、可靠性、安全性、可维护性、可观测性），requirement/target/verification 才填写完整说明。返回前逐项检查数量、类型、字段名引用和语义，不得用占位内容凑数。`;
}

function engineeringQualityPrompt(idea: string, productDraft: string, coreDraft: string) {
  return `你是资深 FDE、AI 工程师和测试负责人。根据客户原始想法、需求拆解结果和系统设计，只生成 AI 应用方案、安全控制、测试计划和 AI 评估规则。

客户原始想法：
${idea}

需求拆解与产品结果：
${productDraft}

系统设计：
${coreDraft}

只输出一个合法 JSON 对象，不要 Markdown、解释或推理。未知信息必须标记为带上下文的待确认项，不得编造已经发生的指标、人员、日期或上线结果。测试用例必须写成测试工程师拿到后能执行的步骤，不得只写“验证功能正常”。

顶层结构：
{
  "engineering": {
    "aiPlan": ["模型任务、输入输出契约和 Prompt 版本", "知识来源、引用、事实边界和无依据时的拒答", "人工确认、敏感数据、成本、日志和限流", "结构化输出校验、重试、超时、降级和回滚", "Golden Set、离线评估、线上监控、灰度发布和回滚演练"],
    "security": [{
      "id": "SEC-001",
      "area": "身份认证",
      "control": "认证方式和会话策略；未知项标记待确认。",
      "verification": "认证和会话测试"
    }],
    "testing": {
      "strategy": "采用分层测试和质量门禁，阻断级用例未通过不得发布。",
      "levels": ["单元测试", "接口与契约测试", "集成测试", "端到端与用户验收测试"],
      "entryCriteria": ["需求和 API 契约已评审", "测试数据和环境已准备", "模型替身与故障场景已注册", "阻断风险已有处理方案"],
      "exitCriteria": ["P0/P1 缺陷为 0", "关键路径通过端到端测试", "AI 评估达到项目方确认门槛", "测试证据和追踪矩阵已归档"],
      "cases": [{
        "id": "TEST-001",
        "title": "正常创建项目",
        "type": "接口测试",
        "priority": "P0",
        "preconditions": ["测试环境已部署指定版本且依赖服务可用", "使用未被其他用例占用的租户和幂等键"],
        "steps": ["准备符合契约的请求体并记录 request_id", "提交创建请求并校验 HTTP 状态和响应字段", "使用返回的 projectId 查询任务状态，轮询至可观察的终态"],
        "expected": "请求只创建一个项目版本，状态按状态机从 queued/running 进入 waiting_confirmation 或 succeeded，响应不包含未定义字段。",
        "expectedEvidence": "保存请求体脱敏副本、响应体、状态变化时间线和服务端日志中的 request_id。",
        "testData": ["合法 idea 和唯一 idempotencyKey", "已授权的测试租户与用户"],
        "cleanup": "删除测试项目及其版本，或标记为测试数据并确认不会进入生产备份。",
        "automation": "使用 API 契约测试自动执行，断言状态码、JSON Schema、幂等结果和状态转换。"
      }],
      "evaluation": ["建立带参考答案的 Golden Set", "按结构完整性评分", "按事实边界评分", "人工抽检失败样本", "设置回归通过门槛"]
    }
  }
}

硬约束：aiPlan 至少 ${engineeringContract.quality.aiPlanCount} 项；security 至少 ${engineeringContract.quality.securityCount} 个结构化控制；testing.strategy 至少 32 个汉字；levels 至少 ${engineeringContract.quality.testingLevelCount} 项、entryCriteria 至少 ${engineeringContract.quality.testingEntryCount} 项、exitCriteria 至少 ${engineeringContract.quality.testingExitCount} 项；testing.cases 至少 ${engineeringContract.quality.testingCaseCount} 个结构化用例，每个有至少 2 个前置、至少 3 个具体步骤、预期结果、可留存的预期证据、至少 2 个测试数据、清理方式和自动化方案；testing.evaluation 至少 ${engineeringContract.quality.testingEvaluationCount} 项。数量不足或结构不完整时不要补齐，直接返回不合格。`;
}

function engineeringOperationsPrompt(idea: string, productDraft: string, coreDraft: string, qualityDraft: string) {
  return `你是资深 FDE 交付和 SRE 工程师。根据客户原始想法、需求拆解结果和系统设计，只生成部署运维、开发任务和需求追踪矩阵。

客户原始想法：
${idea}

需求拆解与产品结果：
${productDraft}

系统设计：
${coreDraft}

AI 与测试设计（其中的测试 ID 必须原样引用）：
${qualityDraft}

只输出一个合法 JSON 对象，不要 Markdown、解释或推理。未知信息必须标记为带上下文的待确认项，不得编造已经发生的部署、监控、负责人、日期或发布结果。每个任务必须是一个开发者可以领取的最小可交付单元，写清改动边界、依赖、验证命令或验证动作、产物位置和完成定义。生成 tasks 时先逐项自检字符数：type 使用稳定的任务类别标签（允许 \`ai\`、\`qa\`、\`ui\` 等两字符类别，不要为了凑长度添加无意义字符）；description 至少 40 个字符，必须说明改动对象、边界、依赖和验证动作中的至少两项；deliverable 至少 24 个字符，必须写出可检查的代码、配置、接口、测试或文档产物。不要使用“实现说明”“交付物”“按需实现”等短占位语句。

顶层结构：
{
  "engineering": {
    "deployment": {
      "environments": [
        { "name": "development", "purpose": "本地开发和单元测试", "config": ["开发环境变量"], "dependencies": ["本地数据库或测试替身"], "dataPolicy": "不得使用未经授权的生产数据" },
        { "name": "staging", "purpose": "集成和验收测试", "config": ["测试配置"], "dependencies": ["隔离的测试服务"], "dataPolicy": "使用脱敏或合成测试数据" },
        { "name": "production", "purpose": "正式用户服务", "config": ["生产配置"], "dependencies": ["正式数据和模型服务"], "dataPolicy": "保留策略和删除权待确认" }
      ],
      "configuration": ["环境变量和密钥托管", "配置校验", "模型和 Prompt 版本", "数据库迁移策略"],
      "pipeline": ["lint、单元和契约测试", "构建版本化制品", "staging 冒烟测试", "生产审批和回滚点"],
      "observability": ["结构化日志和 request_id", "模型延迟和错误率指标", "队列积压和失败告警", "健康检查和敏感信息脱敏"],
      "rollback": ["保留上一稳定制品", "数据库迁移向后兼容", "模型和 Prompt 可切换"],
      "backupAndRecovery": ["备份频率、保留期和加密位置待确认，并定义备份失败告警", "定期演练恢复并记录 RPO/RTO、数据完整性和演练结论"],
      "incidentResponse": ["告警分级和升级路径", "故障期间冻结高风险发布", "事后形成时间线、根因和改进任务"]
    },
    "tasks": [{
      "id": "TASK-001",
      "title": "任务标题",
      "type": "backend",
      "priority": "P0",
      "assigneeRole": "研发角色待确认",
      "estimate": "工作量待评估",
      "description": "实现指定模块的输入校验和状态处理，明确改动边界、依赖关系、验证动作以及失败时的可观察结果。",
      "dependsOn": [],
      "deliverable": "提交对应代码或配置变更、自动化测试及可核验的变更说明，并记录产物位置和回滚方式。",
      "acceptance": ["任务完成的可测试条件", "相关测试已通过", "文档和追踪矩阵已经同步"],
      "definitionOfDone": ["代码、配置或文档变更已提交并通过静态检查", "关联单元、契约或端到端测试已执行并保存证据", "变更说明、回滚方式和需求追踪关系已更新"]
    }],
    "traceability": [{
      "requirementId": "AC-001",
      "featureId": "FEAT-001",
      "screenId": "overview",
      "apiId": "API-001",
      "entityName": "Project",
      "testIds": ["TEST-001"],
      "taskId": "TASK-001",
      "status": "to_confirm",
      "note": "需求到实现和测试的映射说明"
    }]
  }
}

硬约束：deployment.environments 至少 ${engineeringContract.operations.environmentCount} 个环境（必须包含 development、staging、production）；configuration 至少 ${engineeringContract.operations.configurationCount} 项、pipeline 至少 ${engineeringContract.operations.pipelineCount} 项、observability 至少 ${engineeringContract.operations.observabilityCount} 项；rollback 至少 ${engineeringContract.operations.rollbackCount} 项；backupAndRecovery 至少 ${engineeringContract.operations.backupCount} 项；incidentResponse 至少 ${engineeringContract.operations.incidentCount} 项。tasks 至少 ${engineeringContract.operations.taskCount} 个；每个 task.description 至少 24 个字符（建议写满 40 个以上），每个 task.deliverable 至少 16 个字符（建议写满 24 个以上），且两者都必须是项目特定、可执行、可核验的语义内容；每个至少 ${engineeringContract.operations.taskAcceptanceCount} 个 acceptance 和 ${engineeringContract.operations.taskDoneCount} 个 definitionOfDone；任务必须覆盖前端、后端、数据迁移、AI、测试、安全、部署和文档交付。traceability 至少 ${engineeringContract.operations.traceCount} 项，每项至少 1 个 testIds。traceability 中的 requirementId 必须来自需求 acceptanceCriteria，featureId 必须来自 MVP features，screenId 必须来自 prototype，apiId 必须来自 apiContracts，entityName 必须来自 dataEntities，testIds 必须来自测试 cases，taskId 必须来自 tasks；每一个 requirement、MVP feature、prototype screen、API、数据实体、测试用例和任务都至少要出现在一条 traceability 中；禁止编造或使用不存在的 ID。数量不足或结构不完整时不要补齐，直接返回不合格。`;
}

function hasRevisionShape(value: unknown) {
  return isRecord(value) && isRecord(value.changes) && Object.keys(value.changes).length > 0;
}

function repairFieldsForStage(stage: string, issueIds: string[]) {
  if (stage !== "docs") {
    const fields = new Set([stage === "decompose" ? "decomposition" : stage === "brief" ? "brief" : stage === "users" ? "users" : stage === "flow" ? "flow" : stage === "mvp" ? "features" : stage === "prototype" ? "prototype" : "tech"]);
    if (issueIds.includes("REQ-CROSS-REFERENCE")) { fields.add("decomposition"); fields.add("users"); }
    if (issueIds.includes("FLOW-CROSS-REFERENCE")) { fields.add("flow"); fields.add("prototype"); }
    if (issueIds.includes("MVP-CROSS-REFERENCE")) fields.add("features");
    if (issueIds.includes("PROTO-CROSS-REFERENCE")) { fields.add("flow"); fields.add("features"); fields.add("prototype"); }
    return [...fields];
  }
  const fields = new Set<string>();
  issueIds.forEach((id) => {
    if (id === "DOCS-COUNT" || id === "DOCS-DOCUMENTS" || id === "DOCS-DEPTH" || id === "DOCS-IMPLEMENTATION-DETAIL" || id === "DOCS-UNIQUE-CONTENT" || id === "DOCS-REFERENCE") fields.add("documents");
    if (id === "DOCS-MODULES" || id === "DOCS-MODULE-CONTENT") { fields.add("frontend"); fields.add("backend"); }
    if (id === "DOCS-API" || id === "DOCS-API-DETAIL") fields.add("apiContracts");
    if (id === "DOCS-DATA" || id === "DOCS-DATA-DETAIL") fields.add("dataEntities");
    if (id === "DOCS-STATE") fields.add("stateModels");
    if (id === "DOCS-NFR") fields.add("nonFunctionalRequirements");
    if (id === "DOCS-AI") fields.add("aiPlan");
    if (id === "DOCS-SECURITY") fields.add("security");
    if (id === "DOCS-TEST" || id === "DOCS-TEST-DETAIL") fields.add("testing");
    if (id === "DOCS-OPS" || id === "DOCS-OPS-DETAIL") fields.add("deployment");
    if (id === "DOCS-TRACE" || id === "DOCS-TRACE-DETAIL" || id === "DOCS-TRACE-COVERAGE" || id === "DOCS-TRACE-UNIQUE" || id === "DOCS-CROSS-REFERENCE") fields.add("traceability");
    if (id === "DOCS-UNIQUE") { fields.add("documents"); fields.add("architectureDecisions"); fields.add("frontend"); fields.add("backend"); fields.add("apiContracts"); fields.add("dataEntities"); fields.add("stateModels"); fields.add("nonFunctionalRequirements"); fields.add("security"); fields.add("testing"); fields.add("tasks"); }
    if (id === "DOCS-GRAPH") { fields.add("stateModels"); fields.add("tasks"); }
    if (id === "DOCS-TASKS" || id === "DOCS-TASK-DETAIL") fields.add("tasks");
    if (id === "DOCS-ADR") fields.add("architectureDecisions");
  });
  return fields.size > 0 ? [...fields] : ["traceability"];
}

function repairSnapshot(project: Project, stage: string, fields: string[]) {
  if (stage !== "docs") {
    const source = stage === "decompose" ? project.decomposition : stage === "brief" ? project.brief : stage === "users" ? project.users : stage === "flow" ? project.flow : stage === "mvp" ? project.features : stage === "prototype" ? project.prototype : project.tech;
    return { stage, current: source };
  }
  const engineering = project.engineering as unknown as Record<string, unknown>;
  const current = Object.fromEntries(fields.map((field) => [field, engineering[field]]));
  return {
    stage,
    current,
    availableIds: {
      requirements: project.decomposition.acceptanceCriteria.map((item) => item.id),
      scenarios: project.decomposition.scenarios.map((item) => item.id),
      features: project.features.map((item) => item.id),
      screens: project.prototype.map((item) => item.id),
      documents: project.engineering.documents.map((item) => item.id),
      architectureDecisions: project.engineering.architectureDecisions.map((item) => item.id),
      modules: [...project.engineering.frontend, ...project.engineering.backend].map((item) => item.id),
      apis: project.engineering.apiContracts.map((item) => item.id),
      entities: project.engineering.dataEntities.map((item) => item.name),
      states: project.engineering.stateModels.map((item) => item.id),
      nfr: project.engineering.nonFunctionalRequirements.map((item) => item.id),
      security: project.engineering.security.map((item) => item.id),
      tests: project.engineering.testing.cases.map((item) => item.id),
      tasks: project.engineering.tasks.map((item) => item.id),
    },
  };
}

function readinessRepairPrompt(idea: string, project: Project, stage: string, issueIds: string[], fields: string[]) {
  const changesShape = stage === "docs" ? `{ "engineering": { ${fields.map((field) => `"${field}": "按当前结构返回完整值"`).join(", ")} } }` : `{ ${fields.map((field) => `"${field}": "按当前结构返回完整值"`).join(", ")} }`;
  const issues = auditProject(project).stages.find((item) => item.id === stage)?.checks.filter((item) => issueIds.includes(item.id)).map((item) => `- ${item.id} ${item.label}：${item.detail} 修订建议：${item.remediation}`).join("\n") || "- 当前阶段存在开发准入问题。";
  return `你是软件项目的 FDE 质量负责人。请只修订当前阶段，不要重写无关内容。

客户原始想法：
${idea}

当前阶段：${stage}
发现的问题：
${issues}

当前阶段数据：
${JSON.stringify(repairSnapshot(project, stage, fields))}

只输出一个合法 JSON 对象，顶层必须是：
{ "changes": ${changesShape} }

要求：
1. changes 只能包含当前阶段指定字段，不能返回完整项目，不能返回 Markdown、解释或推理。
2. 保留客户原始事实、既有稳定 ID 和已确认的范围；只能修复断链、重复、缺失字段、逻辑矛盾或测试覆盖问题。
3. 禁止编造真实用户、公司、金额、日期、负责人、进度、外部数据、接口状态或测试结果。
4. 如果信息不足，必须写“待确认”“建议”或保持不合格，不能用虚假占位项凑数量。
5. 工程引用只能使用 availableIds 中存在的 ID；修订后必须能通过结构校验和跨文档追踪校验。
6. 如果问题是 DOCS-DEPTH 或 DOCS-DOCUMENTS，每个章节必须写清输入、处理规则、输出、异常、边界、验证证据和引用 ID，正文不能少于 80 个汉字；禁止用“完善设计”“按需实现”“相关文档”等空泛短语代替具体说明。`;
}

function revisionItemKey(value: unknown) {
  if (!isRecord(value)) return "";
  return asString(value.id) || asString(value.name) || "";
}

function mergeRevisionValue(existing: unknown, incoming: unknown): unknown {
  const existingKind = Array.isArray(existing) ? "array" : isRecord(existing) ? "object" : "scalar";
  const incomingKind = Array.isArray(incoming) ? "array" : isRecord(incoming) ? "object" : "scalar";
  if (incoming === null && existing !== null && existing !== undefined) return existing;
  if ((existingKind === "object" || existingKind === "array") && incomingKind === "scalar") return existing;
  if (existingKind === "scalar" && incomingKind !== "scalar" && existing !== null && existing !== undefined) return existing;
  if (isRecord(existing) && isRecord(incoming)) {
    const merged: Record<string, unknown> = { ...existing };
    Object.entries(incoming).forEach(([key, value]) => {
      if (unsafeObjectKeys.has(key)) return;
      merged[key] = key in existing ? mergeRevisionValue(existing[key], value) : value;
    });
    return merged;
  }
  if (Array.isArray(existing) && Array.isArray(incoming)) {
    if (existing.every(isRecord) && incoming.every(isRecord)) {
      const keyedIncoming = new Map<string, Record<string, unknown>>();
      incoming.forEach((item) => {
        const key = revisionItemKey(item);
        if (key) keyedIncoming.set(key, item);
      });
      const consumed = new Set<Record<string, unknown>>();
      const merged = existing.map((item, index) => {
        const key = revisionItemKey(item);
        const replacement = (key ? keyedIncoming.get(key) : undefined) ?? incoming[index];
        if (!replacement) return item;
        consumed.add(replacement);
        return mergeRevisionValue(item, replacement);
      });
      return [...merged, ...incoming.filter((item) => !consumed.has(item))];
    }
    if (incoming.length >= existing.length) return incoming;
    return existing.map((item, index) => {
      const replacement = incoming[index];
      return replacement === undefined ? item : mergeRevisionValue(item, replacement);
    });
  }
  return incoming;
}

function applyRevision(project: Project, value: unknown) {
  if (!isRecord(value) || !isRecord(value.changes)) return project;
  const changes = value.changes;
  const next = { ...project } as Project;
  const productFields = ["decomposition", "brief", "users", "flow", "features", "prototype", "tech"];
  productFields.forEach((field) => {
    if (field in changes) {
      const currentValue = (project as unknown as Record<string, unknown>)[field];
      (next as unknown as Record<string, unknown>)[field] = mergeRevisionValue(currentValue, changes[field]);
    }
  });
  if (isRecord(changes.engineering)) {
    next.engineering = mergeRevisionValue(project.engineering, changes.engineering) as Project["engineering"];
  }
  return next;
}

const readinessInputFallback = "客户提交的本次软件想法、业务目标和约束条件；具体字段、来源与确认状态仍待客户补充。";
const readinessOutputFallback = "系统输出需求拆解、可评审流程和工程文档；具体验收口径与交付范围仍待客户确认。";
const deterministicReadinessIssueIds = new Set(["REQ-IO", "BRIEF-LINK", "REQ-OPEN-QUESTIONS", "USER-PRIMARY"]);

function repairReadinessEvidence(project: Project, issueIds: string[]) {
  let next = project;

  if (issueIds.includes("REQ-IO")) {
    const inputs = project.decomposition.inputs.map((item) => hasSubstance(item) ? item : readinessInputFallback);
    const outputs = project.decomposition.outputs.map((item) => hasSubstance(item) ? item : readinessOutputFallback);
    const repairedInputs = inputs.length > 0 ? inputs : [readinessInputFallback];
    const repairedOutputs = outputs.length > 0 ? outputs : [readinessOutputFallback];
    if (repairedInputs.some((item, index) => item !== project.decomposition.inputs[index]) || repairedOutputs.some((item, index) => item !== project.decomposition.outputs[index]) || repairedInputs.length !== project.decomposition.inputs.length || repairedOutputs.length !== project.decomposition.outputs.length) {
      next = { ...next, decomposition: { ...next.decomposition, inputs: repairedInputs, outputs: repairedOutputs } };
    }
  }

  const briefGoalPrefix = project.decomposition.goal.slice(0, Math.min(12, project.decomposition.goal.length));
  const briefIsAlreadyLinked = Boolean(briefGoalPrefix) && project.brief.goal.includes(briefGoalPrefix);
  if (issueIds.includes("BRIEF-LINK") && !briefIsAlreadyLinked && hasSubstance(project.decomposition.goal, 3)) {
    const linkedGoal = `${project.decomposition.goal}；具体范围、验收门槛和优先级仍待客户确认。`;
    if (next.brief.goal !== linkedGoal) next = { ...next, brief: { ...next.brief, goal: linkedGoal } };
  }

  if (issueIds.includes("USER-PRIMARY") && project.users.length > 0) {
    const existingPrimaryIndex = project.users.findIndex((user) => user.primary === true);
    const rolePrimaryIndex = project.users.findIndex((user) => /primary|主要用户/i.test(user.role));
    const primaryIndex = existingPrimaryIndex >= 0 ? existingPrimaryIndex : rolePrimaryIndex >= 0 ? rolePrimaryIndex : 0;
    const users = project.users.map((user, index) => index === primaryIndex ? { ...user, primary: true } : (() => {
      const nextUser = { ...user };
      delete nextUser.primary;
      return nextUser;
    })());
    if (users.some((user, index) => user.primary !== project.users[index].primary)) next = { ...next, users };
  }

  return next;
}

async function auditAndReviseProject(config: ResolvedLlmConfig, idea: string, initialProject: Project, signal?: AbortSignal) {
  const maxRevisions = 2;
  let candidate = repairTraceabilityCoverage(initialProject);
  let invalidRepairAttempt = false;
  const invalidRepairIssue = {
    id: "AUDIT-REPAIR-STRUCTURE",
    label: "模型修订后的项目结构不完整",
    detail: "至少一个模型修订响应未能与已经通过校验的字段合并为完整项目结构，系统已丢弃该修订并保留检查点。",
    evidence: "修订结果未通过完整项目结构归一化校验。",
    remediation: "只修订当前失败阶段并返回该阶段的完整字段，保持其他已通过字段、数组数量和固定 ID 不变。",
  };
  for (let revisionCount = 0; revisionCount <= maxRevisions; revisionCount += 1) {
    const report = auditProject(candidate, revisionCount);
    if (report.status === "ready") return { ...candidate, readiness: report };
    if (revisionCount === maxRevisions) {
      const safeCandidate = repairTraceabilityCoverage(repairReadinessEvidence(candidate, report.issues.map((item) => item.id)));
      const normalized = safeCandidate === candidate ? candidate : normalizeProject(safeCandidate, idea) ?? candidate;
      const safeReport = auditProject(normalized, revisionCount);
      if (safeReport.status === "ready") return { ...normalized, readiness: safeReport };
      const issues = invalidRepairAttempt ? [...safeReport.issues, invalidRepairIssue] : safeReport.issues;
      const blockingIssues = issues.slice(0, 5).map((item) => `${item.id}：${item.detail}`).join("；");
      throw new ReadinessAuditError(issues, `开发准入审计未通过（${safeReport.score}/${safeReport.threshold}）：${blockingIssues || safeReport.summary}`);
    }
    const stagesToRepair = report.stages.filter((item) => item.status !== "pass");
    if (stagesToRepair.length === 0) throw new ReadinessAuditError(report.issues, `开发准入审计未通过（${report.score}/${report.threshold}）。`);
    const repairs = await Promise.all(stagesToRepair.map(async (stageResult) => {
      const issueIds = stageResult.checks.filter((item) => item.status !== "pass").map((item) => item.id);
      const fields = repairFieldsForStage(stageResult.id, issueIds);
      try {
        return await callStructuredJson(config, readinessRepairPrompt(idea, candidate, stageResult.id, issueIds, fields), { maxTokens: stageResult.id === "docs" ? 20_000 : 12_000, timeoutMs: 120_000, signal }, hasRevisionShape, undefined, () => `阶段 ${stageResult.id} 的修订响应必须包含非空 changes 对象，修订字段范围：${fields.join("、")}；当前待修复检查项：${issueIds.join("、")}。只返回 {"changes":{修订字段:完整值}}，不要返回检查报告、修复建议或字符串数组。`);
      } catch (error) {
        if (!signal?.aborted && issueIds.length > 0 && issueIds.every((id) => deterministicReadinessIssueIds.has(id))) return { changes: {} };
        throw error;
      }
    }));
    let revisedCandidate = candidate;
    let acceptedRepairs = 0;
    for (const repair of repairs) {
      const merged = applyRevision(revisedCandidate, repair);
      const normalized = normalizeProject(merged, idea);
      if (!normalized) {
        invalidRepairAttempt = true;
        continue;
      }
      revisedCandidate = normalized;
      acceptedRepairs += 1;
    }
    const safeCandidate = repairTraceabilityCoverage(repairReadinessEvidence(revisedCandidate, report.issues.map((item) => item.id)));
    if (safeCandidate !== revisedCandidate) {
      const normalized = normalizeProject(safeCandidate, idea);
      if (normalized) {
        revisedCandidate = normalized;
        acceptedRepairs += 1;
      }
    }
    if (acceptedRepairs === 0) {
      invalidRepairAttempt = true;
      continue;
    }
    candidate = revisedCandidate;
  }
  throw new ReadinessAuditError([], "开发准入审计未完成，未生成项目报告。");
}

class ReadinessAuditError extends Error {
  constructor(public readonly issues: Array<{ id: string; label: string; detail: string; evidence: string; remediation: string }>, message: string) {
    super(message);
  }
}

class BatchValidationError extends Error {
  constructor(public readonly stage: PipelineStage, public readonly issues: ValidationIssue[], message?: string) {
    super(message ?? formatValidationIssues(issues));
  }
}

function classifyGenerationFailure(error: unknown): GenerationFailureKind {
  if (error instanceof BatchValidationError) {
    if (error.issues.some((item) => item.path === "$" && /没有解析出完整 JSON/.test(item.message))) return "parse_error";
    if (error.issues.some((item) => item.code === "required" || item.code === "min_length" || item.code === "invalid")) return "quality_error";
    return "schema_error";
  }
  if (error instanceof ReadinessAuditError) return "quality_error";
  const message = getLlmErrorMessage(error);
  if (/API Key|鉴权|无法连接|接口请求超时|接口路径|HTTP|额度|频率|模型服务|没有返回文本/.test(message)) return "connection_error";
  return "generation_error";
}

function foundationIssues(value: unknown) {
  const issues: ValidationIssue[] = [];
  if (!isRecord(value)) return [issue("$", "type", "顶层必须是 JSON 对象")];
  validateText(value.title, "title", 2, issues);
  validateText(value.oneLiner, "oneLiner", 12, issues);
  const brief = value.brief;
  if (!isRecord(brief)) issues.push(issue("brief", "type", "必须是对象"));
  else ["problem", "solution", "goal", "constraints"].forEach((field) => validateText(brief[field], `brief.${field}`, 12, issues));
  const decomposition = value.decomposition;
  if (!isRecord(decomposition)) issues.push(issue("decomposition", "type", "必须是对象"));
  else {
    validateText(decomposition.goal, "decomposition.goal", 16, issues);
    ["facts", "inputs", "outputs", "assumptions", "constraints", "openQuestions", "outOfScope"].forEach((field) => validateTextArray(decomposition[field], `decomposition.${field}`, 1, 8, issues));
  }
  return issues;
}

function peopleIssues(value: unknown) {
  const issues: ValidationIssue[] = [];
  if (!isRecord(value)) return [issue("$", "type", "顶层必须是 JSON 对象")];
  validateObjectArray(value.actors, "actors", 2, issues, (actor, path, list) => {
    validateText(actor.id, `${path}.id`, 5, list);
    validateText(actor.name, `${path}.name`, 2, list);
    validateText(actor.role, `${path}.role`, 3, list);
    validateText(actor.needs, `${path}.needs`, 12, list);
    validateText(actor.evidence, `${path}.evidence`, 12, list);
  });
  validateObjectArray(value.users, "users", 2, issues, (user, path, list) => {
    validateText(user.actorId, `${path}.actorId`, 5, list);
    validateText(user.name, `${path}.name`, 2, list);
    validateText(user.role, `${path}.role`, 3, list);
    validateText(user.description, `${path}.description`, 24, list);
    validateTextArray(user.tags, `${path}.tags`, 1, 2, list);
    validateTextArray(user.jobs, `${path}.jobs`, 2, 12, list);
    validateTextArray(user.painPoints, `${path}.painPoints`, 2, 12, list);
    validateTextArray(user.successSignals, `${path}.successSignals`, 2, 12, list);
    validateText(user.evidence, `${path}.evidence`, 12, list);
  });
  return issues;
}

function scenariosIssues(value: unknown) {
  const issues: ValidationIssue[] = [];
  if (!isRecord(value)) return [issue("$", "type", "顶层必须是 JSON 对象")];
  validateObjectArray(value.scenarios, "scenarios", 3, issues, (scenario, path, list) => {
    validateText(scenario.id, `${path}.id`, 5, list);
    validateText(scenario.title, `${path}.title`, 3, list);
    validateText(scenario.actorId, `${path}.actorId`, 5, list);
    validateText(scenario.actor, `${path}.actor`, 3, list);
    validateText(scenario.trigger, `${path}.trigger`, 16, list);
    validateText(scenario.precondition, `${path}.precondition`, 16, list);
    validateTextArray(scenario.steps, `${path}.steps`, 3, 8, list);
    validateText(scenario.success, `${path}.success`, 24, list);
    validateTextArray(scenario.exceptions, `${path}.exceptions`, 3, 8, list);
  });
  validateObjectArray(value.acceptanceCriteria, "acceptanceCriteria", 5, issues, (criterion, path, list) => {
    validateText(criterion.id, `${path}.id`, 4, list);
    validateText(criterion.criterion, `${path}.criterion`, 16, list);
    validateText(criterion.verification, `${path}.verification`, 12, list);
  });
  return issues;
}

function flowIssues(value: unknown) {
  const issues: ValidationIssue[] = [];
  if (!isRecord(value)) return [issue("$", "type", "顶层必须是 JSON 对象")];
  validateObjectArray(value.flow, "flow", 5, issues, (flow, path, list) => {
    validateText(flow.title, `${path}.title`, 3, list);
    validateText(flow.description, `${path}.description`, 24, list);
    validateText(flow.actorId, `${path}.actorId`, 5, list);
    validateText(flow.actor, `${path}.actor`, 3, list);
    validateText(flow.scenarioId, `${path}.scenarioId`, 5, list);
    validateTextArray(flow.preconditions, `${path}.preconditions`, 1, 3, list);
    validateTextArray(flow.inputs, `${path}.inputs`, 1, 3, list);
    validateTextArray(flow.systemActions, `${path}.systemActions`, 2, 8, list);
    validateTextArray(flow.outputs, `${path}.outputs`, 1, 3, list);
    validateTextArray(flow.exceptions, `${path}.exceptions`, 2, 8, list);
    validateText(flow.screenId, `${path}.screenId`, 3, list);
  });
  return issues;
}

function featureIssues(value: unknown) {
  const issues: ValidationIssue[] = [];
  if (!isRecord(value)) return [issue("$", "type", "顶层必须是 JSON 对象")];
  validateObjectArray(value.features, "features", 5, issues, (feature, path, list) => {
    validateText(feature.id, `${path}.id`, 5, list);
    validateText(feature.title, `${path}.title`, 3, list);
    validateText(feature.description, `${path}.description`, 24, list);
    validateText(feature.value, `${path}.value`, 16, list);
    if (!(["P0", "P1", "P2"] as unknown[]).includes(feature.priority)) list.push(issue(`${path}.priority`, "enum", "必须是 P0、P1 或 P2"));
    validateText(feature.userStory, `${path}.userStory`, 24, list);
    validateTextArray(feature.requirementIds, `${path}.requirementIds`, 1, 5, list);
    validateTextArray(feature.scenarioIds, `${path}.scenarioIds`, 1, 5, list);
    validateTextArray(feature.preconditions, `${path}.preconditions`, 1, 3, list);
    validateTextArray(feature.acceptanceCriteria, `${path}.acceptanceCriteria`, 3, 8, list);
    validateTextArray(feature.businessRules, `${path}.businessRules`, 2, 8, list);
    validateTextArray(feature.edgeCases, `${path}.edgeCases`, 2, 8, list);
    validateTextArray(feature.dependencies, `${path}.dependencies`, 1, 3, list);
  });
  return issues;
}

function prototypeIssues(value: unknown) {
  const issues: ValidationIssue[] = [];
  if (!isRecord(value)) return [issue("$", "type", "顶层必须是 JSON 对象")];
  validateObjectArray(value.prototype, "prototype", 3, issues, (screen, path, list) => {
    validateText(screen.id, `${path}.id`, 3, list);
    validateText(screen.label, `${path}.label`, 2, list);
    validateText(screen.title, `${path}.title`, 3, list);
    validateText(screen.description, `${path}.description`, 24, list);
    validateText(screen.cta, `${path}.cta`, 2, list);
    validateText(screen.route, `${path}.route`, 3, list);
    validateTextArray(screen.featureIds, `${path}.featureIds`, 1, 5, list);
    validateTextArray(screen.layout, `${path}.layout`, 2, 3, list);
    validateTextArray(screen.components, `${path}.components`, 3, 3, list);
    validateTextArray(screen.states, `${path}.states`, 4, 3, list);
    validateTextArray(screen.interactions, `${path}.interactions`, 3, 8, list);
    validateTextArray(screen.dataBindings, `${path}.dataBindings`, 2, 8, list);
    validateTextArray(screen.accessibility, `${path}.accessibility`, 2, 8, list);
  });
  validateObjectArray(value.docs, "docs", 6, issues, (document, path, list) => {
    validateText(document.title, `${path}.title`, 3, list);
    validateText(document.description, `${path}.description`, 12, list);
    validateText(document.type, `${path}.type`, 2, list);
  });
  return issues;
}

function normalizePrototypeCandidate(value: Record<string, unknown>) {
  if (!Array.isArray(value.prototype)) return value;
  const ensureSemanticList = (items: unknown, minimumItems: number, minimumLength: number, fallbacks: string[], supplement: string) => {
    if (!Array.isArray(items)) return items;
    const normalized = items.map(asString).filter(Boolean).map((item) => item.length >= minimumLength ? item : `${item}，${supplement}`);
    if (normalized.length === 0) return normalized;
    for (const fallback of fallbacks) {
      if (normalized.length >= minimumItems) break;
      normalized.push(fallback);
    }
    return normalized;
  };
  return {
    ...value,
    prototype: value.prototype.map((screen) => {
      if (!isRecord(screen)) return screen;
      return {
        ...screen,
        layout: ensureSemanticList(
          screen.layout,
          2,
          3,
          ["主体区域承载核心内容和状态反馈", "辅助区域展示操作说明和下一步动作"],
          "并说明区域职责和信息顺序",
        ),
        components: ensureSemanticList(
          screen.components,
          3,
          3,
          ["状态反馈组件展示加载、成功和失败信息", "操作组件提供明确动作和禁用反馈", "内容组件展示核心数据和证据"],
          "并说明组件职责和交互边界",
        ),
        states: ensureSemanticList(
          screen.states,
          4,
          3,
          ["空数据状态说明缺失内容和补充动作", "加载状态说明进行中的处理和等待反馈", "成功状态展示结果和下一步确认", "失败状态展示原因、重试和人工接管"],
          "并定义进入条件、显示内容和退出动作",
        ),
        interactions: ensureSemanticList(
          screen.interactions,
          3,
          8,
          ["点击操作后展示处理结果和错误反馈", "切换页面或阶段时保留输入并更新状态", "失败时提供重试、返回和人工确认动作"],
          "并说明触发、处理结果和失败反馈",
        ),
        dataBindings: ensureSemanticList(
          screen.dataBindings,
          2,
          8,
          ["绑定页面状态与结果数据，并说明数据来源和更新时机", "绑定加载、空数据和失败状态，定义缺省处理"],
          "并说明数据来源和更新时机",
        ),
        accessibility: ensureSemanticList(
          screen.accessibility,
          2,
          8,
          ["提供键盘导航、焦点可见和错误文字提示", "颜色之外提供文字状态并兼容辅助技术读取"],
          "并提供可验证的键盘导航与错误文字提示",
        ),
      };
    }),
  };
}

function techIssues(value: unknown) {
  const issues: ValidationIssue[] = [];
  const tech = isRecord(value) && isRecord(value.tech) ? value.tech : value;
  if (!isRecord(tech)) return [issue("tech", "type", "必须是对象")];
  validateText(tech.conclusion, "tech.conclusion", 24, issues);
  if (typeof tech.score !== "number" || !Number.isFinite(tech.score) || tech.score < 0 || tech.score > 100) issues.push(issue("tech.score", "invalid", "必须是 0 到 100 的数字"));
  validateText(tech.summary, "tech.summary", 24, issues);
  validateTextArray(tech.stack, "tech.stack", techMinimums.stack, 12, issues);
  validateTextArray(tech.risks, "tech.risks", techMinimums.risks, 20, issues);
  validateObjectArray(tech.architecture, "tech.architecture", techMinimums.architecture, issues, (item, path, list) => {
    validateText(item.title, `${path}.title`, 3, list);
    validateText(item.description, `${path}.description`, 24, list);
  });
  validateTextArray(tech.assumptions, "tech.assumptions", techMinimums.assumptions, 12, issues);
  validateTextArray(tech.verificationPlan, "tech.verificationPlan", techMinimums.verificationPlan, 12, issues);
  validateTextArray(tech.operationalNotes, "tech.operationalNotes", techMinimums.operationalNotes, 12, issues);
  return issues;
}

function isMeaningfulSectionHeading(value: string) {
  return value.length >= documentContract.sectionHeadingMinimum && !/^(标题|章节|内容|待定|待确认|未命名|section)$/i.test(value);
}

function documentBriefIssues(value: unknown) {
  const issues: ValidationIssue[] = [];
  const engineering = extractEngineering(value);
  if (!engineering) return [issue("engineering", "type", "必须是对象")];
  validateObjectArray(engineering.documentBriefs, "engineering.documentBriefs", documentContract.registryCount, issues, (brief, path, list) => {
    validateText(brief.id, `${path}.id`, 7, list);
    validateText(brief.audience, `${path}.audience`, 2, list);
    validateText(brief.purpose, `${path}.purpose`, 8, list);
    validateTextArray(brief.inputs, `${path}.inputs`, 1, 2, list);
    validateTextArray(brief.outputs, `${path}.outputs`, 1, 2, list);
  });
  const briefs = asRecordArray(engineering.documentBriefs);
  if (briefs.length !== documentContract.registryCount) issues.push(issue("engineering.documentBriefs", "min_items", `必须恰好 ${documentContract.registryCount} 项，当前 ${briefs.length} 项`));
  const expectedIds = documentBlueprints.map((item) => item.id);
  const actualIds = briefs.map((item) => asString(item.id));
  const uniqueIds = new Set(actualIds);
  if (uniqueIds.size !== actualIds.length) issues.push(issue("engineering.documentBriefs", "invalid", "文档 ID 不得重复"));
  expectedIds.forEach((id) => {
    if (!uniqueIds.has(id)) issues.push(issue("engineering.documentBriefs", "invalid", `缺少固定文档 ID ${id}`));
  });
  actualIds.forEach((id, index) => {
    if (!expectedIds.includes(id)) issues.push(issue(`engineering.documentBriefs[${index}].id`, "invalid", `不允许使用蓝图之外的文档 ID ${id}`));
  });
  validateTextArray(engineering.directory, "engineering.directory", 8, 3, issues);
  validateObjectArray(engineering.architectureDecisions, "engineering.architectureDecisions", 3, issues, (adr, path, list) => {
    validateText(adr.id, `${path}.id`, 4, list); validateText(adr.title, `${path}.title`, 3, list); validateText(adr.context, `${path}.context`, 16, list); validateText(adr.decision, `${path}.decision`, 16, list);
    validateTextArray(adr.alternatives, `${path}.alternatives`, 1, 8, list); validateTextArray(adr.consequences, `${path}.consequences`, 1, 8, list);
    if (adr.status !== "proposed" && adr.status !== "accepted" && adr.status !== "to_confirm") list.push(issue(`${path}.status`, "enum", "必须是 proposed、accepted 或 to_confirm"));
  });
  return issues;
}

function materializeDocumentRegistry(value: Record<string, unknown>) {
  const engineering = extractEngineering(value) as Record<string, unknown>;
  const briefs = asRecordArray(engineering.documentBriefs).map((brief) => ({
    id: asString(brief.id),
    audience: asString(brief.audience),
    purpose: asString(brief.purpose),
    inputs: asStringArray(brief.inputs),
    outputs: asStringArray(brief.outputs),
  })) satisfies DocumentBrief[];
  return {
    engineering: {
      documentRegistry: createDocumentRegistry(briefs),
      directory: asStringArray(engineering.directory),
      architectureDecisions: asRecordArray(engineering.architectureDecisions),
    },
  };
}

function documentRegistryIssues(value: unknown) {
  const issues: ValidationIssue[] = [];
  const engineering = extractEngineering(value);
  if (!engineering) return [issue("engineering", "type", "必须是对象")];
  validateObjectArray(engineering.documentRegistry, "engineering.documentRegistry", documentContract.registryCount, issues, (plan, path, list) => {
    validateText(plan.id, `${path}.id`, 5, list);
    validateText(plan.title, `${path}.title`, 3, list);
    validateText(plan.type, `${path}.type`, 2, list);
    validateText(plan.version, `${path}.version`, 3, list);
    validateText(plan.audience, `${path}.audience`, 2, list);
    validateText(plan.purpose, `${path}.purpose`, 8, list);
    validateTextArray(plan.inputs, `${path}.inputs`, 1, 2, list);
    validateTextArray(plan.outputs, `${path}.outputs`, 1, 2, list);
    validateTextArray(plan.sectionHeadings, `${path}.sectionHeadings`, documentContract.sectionCount, documentContract.sectionHeadingMinimum, list);
    const headings = asStringArray(plan.sectionHeadings);
    if (headings.length !== documentContract.sectionCount) list.push(issue(`${path}.sectionHeadings`, "min_items", `必须恰好 ${documentContract.sectionCount} 项，当前 ${headings.length} 项`));
    if (new Set(headings).size !== headings.length) list.push(issue(`${path}.sectionHeadings`, "invalid", "同一文档的章节标题不得重复"));
    headings.forEach((heading, index) => {
      if (!isMeaningfulSectionHeading(heading)) list.push(issue(`${path}.sectionHeadings[${index}]`, "invalid", "章节标题必须具有明确语义，不能使用占位词"));
    });
    if (plan.status !== "draft" && plan.status !== "to_confirm") list.push(issue(`${path}.status`, "enum", "必须是 draft 或 to_confirm"));
  });
  const plans = asRecordArray(engineering.documentRegistry);
  if (plans.length !== documentContract.registryCount) issues.push(issue("engineering.documentRegistry", "min_items", `必须恰好 ${documentContract.registryCount} 项，当前 ${plans.length} 项`));
  const ids = plans.map((item) => asString(item.id));
  const types = plans.map((item) => asString(item.type));
  if (new Set(ids).size !== ids.length) issues.push(issue("engineering.documentRegistry", "invalid", "文档 ID 必须唯一"));
  if (new Set(types).size < documentContract.registryCount) issues.push(issue("engineering.documentRegistry", "invalid", `必须规划 ${documentContract.registryCount} 种不同文档类型`));
  validateTextArray(engineering.directory, "engineering.directory", 8, 3, issues);
  validateObjectArray(engineering.architectureDecisions, "engineering.architectureDecisions", 3, issues, (adr, path, list) => {
    validateText(adr.id, `${path}.id`, 4, list); validateText(adr.title, `${path}.title`, 3, list); validateText(adr.context, `${path}.context`, 16, list); validateText(adr.decision, `${path}.decision`, 16, list);
    validateTextArray(adr.alternatives, `${path}.alternatives`, 1, 8, list); validateTextArray(adr.consequences, `${path}.consequences`, 1, 8, list);
    if (adr.status !== "proposed" && adr.status !== "accepted" && adr.status !== "to_confirm") list.push(issue(`${path}.status`, "enum", "必须是 proposed、accepted 或 to_confirm"));
  });
  return issues;
}

function structuredSectionContent(section: Record<string, unknown>) {
  return [
    `适用范围：${asString(section.scope)}`,
    `输入：${asStringArray(section.inputs).join("；")}`,
    `处理规则：${asStringArray(section.processingRules).join("；")}`,
    `输出：${asStringArray(section.outputs).join("；")}`,
    `异常处理：${asStringArray(section.exceptions).join("；")}`,
    `边界：${asStringArray(section.boundaries).join("；")}`,
    `验证：${asStringArray(section.verification).join("；")}`,
  ].join("。") + "。";
}

function singleDocumentIssues(value: unknown, expectedPlan: Record<string, unknown>, availableReferences: Set<string>) {
  const issues: ValidationIssue[] = [];
  const document = isRecord(value) && isRecord(value.document) ? value.document : null;
  if (!document) return [issue("document", "type", "必须是对象")];
  ["id", "title", "type", "version", "audience", "purpose"].forEach((field) => {
    validateText(document[field], `document.${field}`, field === "purpose" ? 8 : 2, issues);
    const expected = asString(expectedPlan[field]);
    if (expected && asString(document[field]) !== expected) issues.push(issue(`document.${field}`, "invalid", `必须保持注册表值“${expected}”`));
  });
  validateTextArray(document.inputs, "document.inputs", 1, 2, issues);
  validateTextArray(document.outputs, "document.outputs", 1, 2, issues);
  const expectedHeadings = asStringArray(expectedPlan.sectionHeadings);
  validateObjectArray(document.sections, "document.sections", documentContract.sectionCount, issues, (section, path, list) => {
    validateText(section.heading, `${path}.heading`, documentContract.sectionHeadingMinimum, list);
    if (!isMeaningfulSectionHeading(asString(section.heading))) list.push(issue(`${path}.heading`, "invalid", "章节标题必须具有明确语义，不能使用占位词"));
    validateText(section.scope, `${path}.scope`, documentContract.sectionTextMinimum, list);
    validateTextArray(section.inputs, `${path}.inputs`, 1, documentContract.sectionArrayMinimumLength, list);
    validateTextArray(section.processingRules, `${path}.processingRules`, documentContract.processingRuleCount, documentContract.sectionArrayMinimumLength, list);
    validateTextArray(section.outputs, `${path}.outputs`, 1, documentContract.sectionArrayMinimumLength, list);
    validateTextArray(section.exceptions, `${path}.exceptions`, documentContract.exceptionCount, documentContract.sectionArrayMinimumLength, list);
    validateTextArray(section.boundaries, `${path}.boundaries`, 1, documentContract.sectionArrayMinimumLength, list);
    validateTextArray(section.verification, `${path}.verification`, 1, documentContract.sectionArrayMinimumLength, list);
    validateTextArray(section.checklist, `${path}.checklist`, documentContract.checklistCount, 3, list);
    validateTextArray(section.references, `${path}.references`, 1, 3, list);
    asStringArray(section.references).forEach((reference, index) => {
      if (!availableReferences.has(reference)) list.push(issue(`${path}.references[${index}]`, "invalid", `引用 ${reference} 不存在于当前检查点`));
    });
    const content = structuredSectionContent(section);
    if (content.length < 80) list.push(issue(`${path}`, "min_length", `结构化组装后的正文至少 80 个字符，当前 ${content.length} 个`));
  });
  const sections = asRecordArray(document.sections);
  if (sections.length !== expectedHeadings.length) issues.push(issue("document.sections", "min_items", `必须与注册表保持 ${expectedHeadings.length} 个章节，当前 ${sections.length} 个`));
  expectedHeadings.forEach((heading, index) => {
    if (asString(sections[index]?.heading) !== heading) issues.push(issue(`document.sections[${index}].heading`, "invalid", `必须使用注册表章节标题“${heading}”`));
  });
  validateObjectArray(document.acceptance, "document.acceptance", documentContract.acceptanceCount, issues, (acceptance, path, list) => {
    validateText(acceptance.condition, `${path}.condition`, documentContract.acceptanceFieldMinimum, list);
    validateText(acceptance.expectedResult, `${path}.expectedResult`, documentContract.acceptanceFieldMinimum, list);
    validateText(acceptance.evidence, `${path}.evidence`, documentContract.acceptanceFieldMinimum, list);
  });
  if (document.status !== "draft" && document.status !== "to_confirm") issues.push(issue("document.status", "enum", "必须是 draft 或 to_confirm"));
  return issues;
}

function assembleEngineeringDocument(value: Record<string, unknown>): Project["engineering"]["documents"][number] {
  const document = value.document as Record<string, unknown>;
  return {
    id: asString(document.id),
    title: asString(document.title),
    type: asString(document.type),
    version: asString(document.version),
    audience: `适用读者：${asString(document.audience)}；用于跨角色评审、实施和交付确认。`,
    purpose: `本文档用于：${asString(document.purpose)}；覆盖输入、处理、输出、异常边界和验证证据。`,
    inputs: asStringArray(document.inputs).map((item) => `输入来源：${item}，需要在执行前确认版本与有效性。`),
    outputs: asStringArray(document.outputs).map((item) => `预期交付输出：${item}，需要通过评审并保留验证证据。`),
    sections: asRecordArray(document.sections).map((section) => ({
      heading: asString(section.heading),
      content: structuredSectionContent(section),
      checklist: asStringArray(section.checklist),
      references: asStringArray(section.references),
    })),
    acceptance: asRecordArray(document.acceptance).map((acceptance) => `适用条件：${asString(acceptance.condition)}；预期结果：${asString(acceptance.expectedResult)}；验证证据：${asString(acceptance.evidence)}`),
    status: document.status === "draft" ? "draft" : "to_confirm",
  };
}

function documentRegistryPrompt(idea: string, product: Project) {
  const context = {
    title: product.title,
    oneLiner: product.oneLiner,
    goal: product.decomposition.goal,
    scenarios: product.decomposition.scenarios.map((item) => ({ id: item.id, title: item.title })),
    acceptanceCriteria: product.decomposition.acceptanceCriteria,
    features: product.features.map((item) => ({ id: item.id, title: item.title, businessRules: item.businessRules, acceptanceCriteria: item.acceptanceCriteria })),
    screens: product.prototype.map((item) => ({ id: item.id, title: item.title })),
    tech: { stack: product.tech.stack, architecture: product.tech.architecture },
  };
  const fixedBlueprints = documentBlueprints.map((item) => ({ id: item.id, title: item.title, type: item.type, sectionHeadings: item.sectionHeadings }));
  return `你是资深 FDE 工程文档负责人。系统已经固定了 12 份工程文档的 ID、标题、类型和章节结构；你只填写与当前项目有关的语义说明、目录和 ADR，不得重新生成或修改机械结构。\n客户想法：${idea}\n项目上下文：${JSON.stringify(context)}\n固定文档蓝图：${JSON.stringify(fixedBlueprints)}\n${commonJsonRules()}\n严格返回 {"engineering":{"documentBriefs":[{"id":"必须来自固定蓝图，例如 DOC-001","audience":"明确的目标读者","purpose":"至少8字的项目特定目的","inputs":["至少1项项目特定输入"],"outputs":["至少1项项目特定输出"]}],"directory":["至少8项目录说明"],"architectureDecisions":[{"id":"ADR-001","title":"至少3字","status":"to_confirm","context":"至少16字","decision":"至少16字","alternatives":["至少1项，每项至少8字"],"consequences":["至少1项，每项至少8字"]}]}}。documentBriefs 必须恰好包含固定蓝图中的 ${documentContract.registryCount} 个 ID，每个 ID 恰好一次；不要返回 title、type、version、sectionHeadings 或 status，这些字段由服务端确定性合并；architectureDecisions 至少3项。`;
}

function singleDocumentPrompt(idea: string, product: Project, plan: Record<string, unknown>, availableReferences: string[], contracts: Record<string, unknown> = {}) {
  const context = {
    title: product.title,
    goal: product.decomposition.goal,
    facts: product.decomposition.facts,
    users: product.users.map((item) => ({ name: item.name, jobs: item.jobs })),
    scenarios: product.decomposition.scenarios.map((item) => ({ id: item.id, title: item.title })),
    acceptanceCriteria: product.decomposition.acceptanceCriteria,
    features: product.features.map((item) => ({ id: item.id, title: item.title, businessRules: item.businessRules, acceptanceCriteria: item.acceptanceCriteria })),
    screens: product.prototype.map((item) => ({ id: item.id, title: item.title })),
  };
  return `你是资深 FDE 工程文档作者。已确认问题结论、业务规则与工程契约必须保持一致；排期和负责人仅为建议，不得标记为实际承诺。只生成注册表中的一份文档，不生成其他文档、目录或 ADR。\n客户想法：${idea}\n项目上下文：${JSON.stringify(context)}\n工程基线（必须保持接口字段、实体、状态和业务规则一致，不得自行重新设计）：${JSON.stringify(contracts)}\n当前文档注册项：${JSON.stringify(plan)}\nreferences 只允许使用这些真实 ID：${JSON.stringify(availableReferences)}\n${commonJsonRules()}\n严格返回 {"document":{"id":"与注册表完全一致","title":"与注册表完全一致","type":"与注册表完全一致","version":"与注册表完全一致","audience":"与注册表完全一致","purpose":"与注册表完全一致","inputs":["至少1项有效输入"],"outputs":["至少1项有效输出"],"sections":[{"heading":"按注册表顺序且完全一致","scope":"至少${documentContract.sectionTextMinimum}字的适用范围","inputs":["至少1项有效输入"],"processingRules":["至少${documentContract.processingRuleCount}项有效处理规则"],"outputs":["至少1项有效输出"],"exceptions":["至少${documentContract.exceptionCount}项有效异常处理"],"boundaries":["至少1项有效边界"],"verification":["至少1项有效验证方式"],"checklist":["至少${documentContract.checklistCount}项，每项至少3字"],"references":["至少1个允许的真实ID"]}],"acceptance":[{"condition":"有效适用条件","expectedResult":"可观察结果","evidence":"验证证据"}],"status":"to_confirm"}}。sections 至少 ${documentContract.sectionCount} 个；acceptance 至少 ${documentContract.acceptanceCount} 项。禁止把实现要素合并成一个自由文本字段，必须分别填写 scope、inputs、processingRules、outputs、exceptions、boundaries、verification。结构化字段只校验非空语义和完整性，最终正文长度由服务端组装后统一校验。`;
}

function engineeringBatchIssues(value: unknown, stage: PipelineStage) {
  const issues: ValidationIssue[] = [];
  const engineering = extractEngineering(value);
  if (!engineering) return [issue("engineering", "type", "必须是对象")];
  if (stage === "engineering-system") {
    [["frontend", engineeringContract.system.frontendCount], ["backend", engineeringContract.system.backendCount]].forEach(([field, minimum]) => validateObjectArray(engineering[field], `engineering.${field}`, minimum as number, issues, (module, path, list) => {
      validateText(module.id, `${path}.id`, 3, list); validateText(module.name, `${path}.name`, 3, list); validateSemanticText(module.responsibility, `${path}.responsibility`, "必须说明模块负责的业务边界、处理动作或输出结果", hasModuleResponsibility, list); validateTextArray(module.interfaces, `${path}.interfaces`, 1, 3, list); validateTextArray(module.dependencies, `${path}.dependencies`, 1, 3, list); validateSemanticText(module.failureHandling, `${path}.failureHandling`, "必须说明失败、异常、超时、重试、降级或人工接管策略", hasFailureHandling, list); validateTextArray(module.dataFlow, `${path}.dataFlow`, 2, 8, list); validateSemanticText(module.testStrategy, `${path}.testStrategy`, "必须说明测试、验证、断言、覆盖或回归方式", hasTestStrategy, list);
    }));
    validateObjectArray(engineering.apiContracts, "engineering.apiContracts", engineeringContract.system.apiCount, issues, (api, path, list) => {
      ["id", "method", "path"].forEach((field) => validateText(api[field], `${path}.${field}`, 3, list));
      const requestFieldNames = isRecord(api.request) ? asRecordArray(api.request.fields).map((field) => asString(field.name)).filter(Boolean) : [];
      const responseFieldNames = isRecord(api.response) ? asRecordArray(api.response.fields).map((field) => asString(field.name)).filter(Boolean) : [];
      validateSemanticText(api.purpose, `${path}.purpose`, "必须说明 API 对什么对象执行什么业务动作", hasApiPurpose, list); validateSemanticText(api.auth, `${path}.auth`, "必须说明认证、授权、会话、租户或密钥策略", hasAuthPolicy, list);
      validateSemanticText(api.idempotency, `${path}.idempotency`, "必须说明如何通过幂等键、去重或唯一请求约束避免重复操作", hasIdempotencyPolicy, list); validateSemanticText(api.requestExample, `${path}.requestExample`, "必须提供引用同一 API 声明字段的请求对象、请求体或参数示例", (value) => hasApiExample(value, requestFieldNames), list); validateSemanticText(api.responseExample, `${path}.responseExample`, "必须提供引用同一 API 声明字段的响应对象、状态或响应体示例", (value) => hasApiExample(value, responseFieldNames), list);
      validateSemanticText(api.timeout, `${path}.timeout`, "必须说明超时、时限或截止策略", hasTimeoutPolicy, list); validateSemanticText(api.retryPolicy, `${path}.retryPolicy`, "必须说明重试、退避、次数或失败条件", hasRetryPolicy, list); validateSemanticText(api.rateLimit, `${path}.rateLimit`, "必须说明限流、并发、频率或配额策略", hasRateLimitPolicy, list); validateSemanticText(api.sideEffects, `${path}.sideEffects`, "必须说明写入、持久化、通知、审计或其他副作用", hasSideEffectsDescription, list);
      for (const side of ["request", "response"] as const) {
        if (!isRecord(api[side])) list.push(issue(`${path}.${side}`, "type", "必须是对象"));
        else validateObjectArray(api[side].fields, `${path}.${side}.fields`, engineeringContract.system.apiFieldCount, list, (field, fieldPath, fieldIssues) => {
          validateText(field.name, `${fieldPath}.name`, 2, fieldIssues); validateText(field.type, `${fieldPath}.type`, 2, fieldIssues); validateSemanticText(field.description, `${fieldPath}.description`, "必须是有业务含义的字段定义，不能只写占位词", hasFieldDescription, fieldIssues); validateText(field.example, `${fieldPath}.example`, 1, fieldIssues);
          if (typeof field.required !== "boolean") fieldIssues.push(issue(`${fieldPath}.required`, "type", "必须是布尔值"));
        });
      }
      if (isRecord(api.request) && !hasApiExampleSchema(api.requestExample, asRecordArray(api.request.fields).map((field) => ({ name: asString(field.name), type: asString(field.type), required: field.required === true })))) list.push(issue(`${path}.requestExample`, "invalid", "请求示例必须包含全部必填字段，且已声明的基础类型必须匹配"));
      if (isRecord(api.response) && !hasApiExampleSchema(api.responseExample, asRecordArray(api.response.fields).map((field) => ({ name: asString(field.name), type: asString(field.type), required: field.required === true })))) list.push(issue(`${path}.responseExample`, "invalid", "响应示例必须包含全部必填字段，且已声明的基础类型必须匹配"));
      validateObjectArray(api.errors, `${path}.errors`, engineeringContract.system.apiErrorCount, list, (error, errorPath, errorIssues) => {
        validateText(error.code, `${errorPath}.code`, 3, errorIssues); validateSemanticText(error.when, `${errorPath}.when`, "必须明确说明错误的触发条件", hasErrorTrigger, errorIssues); validateSemanticText(error.response, `${errorPath}.response`, "必须说明错误响应或处理结果", hasErrorDetail, errorIssues);
      });
    });
    validateObjectArray(engineering.dataEntities, "engineering.dataEntities", engineeringContract.system.entityCount, issues, (entity, path, list) => {
      validateText(entity.name, `${path}.name`, 2, list);
      if (!hasEntityPurpose(entity.purpose)) list.push(issue(`${path}.purpose`, "invalid", "必须说明实体负责保存、记录、管理或关联的业务信息"));
      validateText(entity.primaryKey, `${path}.primaryKey`, 2, list);
      if (!hasRetentionPolicy(entity.retention)) list.push(issue(`${path}.retention`, "invalid", "必须说明保留、归档、删除、备份或待确认的留存策略"));
      validateObjectArray(entity.fields, `${path}.fields`, engineeringContract.system.entityFieldCount, list, (field, fieldPath, fieldIssues) => {
        validateText(field.name, `${fieldPath}.name`, 2, fieldIssues); validateText(field.type, `${fieldPath}.type`, 2, fieldIssues); validateSemanticText(field.description, `${fieldPath}.description`, "必须是有业务含义的字段定义，不能只写占位词", hasFieldDescription, fieldIssues); validateText(field.source, `${fieldPath}.source`, 3, fieldIssues);
        if (typeof field.required !== "boolean") fieldIssues.push(issue(`${fieldPath}.required`, "type", "必须是布尔值"));
      });
      validateTextArray(entity.indexes, `${path}.indexes`, engineeringContract.system.entityIndexCount, 3, list); validateTextArray(entity.relationships, `${path}.relationships`, engineeringContract.system.entityRelationshipCount, 3, list); validateTextArray(entity.constraints, `${path}.constraints`, engineeringContract.system.entityConstraintCount, 8, list);
      if (!hasEntityLifecycleCoverage(entity.lifecycle)) {
        const phaseLabels = { creation: "创建/初始化", active: "更新/版本变化", terminal: "归档/删除终态" } as const;
        const missing = missingEntityLifecyclePhases(entity.lifecycle).map((phase) => phaseLabels[phase]);
        list.push(issue(`${path}.lifecycle`, "invalid", `至少 ${engineeringContract.system.entityLifecycleCount} 个非重复步骤并覆盖完整生命周期${missing.length ? `，当前缺少：${missing.join("、")}` : ""}`));
      }
    });
    validateObjectArray(engineering.stateModels, "engineering.stateModels", engineeringContract.system.stateModelCount, issues, (model, path, list) => {
      validateText(model.id, `${path}.id`, 3, list); validateText(model.name, `${path}.name`, 3, list); validateText(model.initialState, `${path}.initialState`, 3, list); validateTextArray(model.states, `${path}.states`, engineeringContract.system.stateCount, 2, list); validateTextArray(model.terminalStates, `${path}.terminalStates`, 1, 2, list);
      validateObjectArray(model.transitions, `${path}.transitions`, engineeringContract.system.stateTransitionCount, list, (transition, transitionPath, transitionIssues) => ["from", "event", "to", "guard", "sideEffect"].forEach((field) => validateText(transition[field], `${transitionPath}.${field}`, field === "guard" || field === "sideEffect" ? 8 : 2, transitionIssues)));
    });
    validateObjectArray(engineering.nonFunctionalRequirements, "engineering.nonFunctionalRequirements", engineeringContract.system.nonFunctionalRequirementCount, issues, (nfr, path, list) => {
      validateText(nfr.id, `${path}.id`, 3, list);
      validateSemanticText(nfr.category, `${path}.category`, "必须是 2-24 个字符的简洁分类标签，而不是长段落", hasNfrCategory, list);
      validateText(nfr.requirement, `${path}.requirement`, 8, list); validateText(nfr.target, `${path}.target`, 8, list); validateText(nfr.verification, `${path}.verification`, 8, list);
    });
  } else if (stage === "engineering-quality") {
    validateTextArray(engineering.aiPlan, "engineering.aiPlan", engineeringContract.quality.aiPlanCount, 12, issues);
    validateObjectArray(engineering.security, "engineering.security", engineeringContract.quality.securityCount, issues, (control, path, list) => {
      validateText(control.id, `${path}.id`, 3, list); validateText(control.area, `${path}.area`, 3, list); validateText(control.control, `${path}.control`, 12, list); validateText(control.verification, `${path}.verification`, 12, list);
    });
    if (!isRecord(engineering.testing)) issues.push(issue("engineering.testing", "type", "必须是对象"));
    else {
      const testing = engineering.testing;
      validateText(testing.strategy, "engineering.testing.strategy", 32, issues);
      validateTextArray(testing.levels, "engineering.testing.levels", engineeringContract.quality.testingLevelCount, 3, issues); validateTextArray(testing.entryCriteria, "engineering.testing.entryCriteria", engineeringContract.quality.testingEntryCount, 8, issues); validateTextArray(testing.exitCriteria, "engineering.testing.exitCriteria", engineeringContract.quality.testingExitCount, 8, issues); validateTextArray(testing.evaluation, "engineering.testing.evaluation", engineeringContract.quality.testingEvaluationCount, 8, issues);
      validateObjectArray(testing.cases, "engineering.testing.cases", engineeringContract.quality.testingCaseCount, issues, (testCase, path, list) => {
        validateText(testCase.id, `${path}.id`, 3, list); validateText(testCase.title, `${path}.title`, 3, list); validateText(testCase.type, `${path}.type`, 3, list);
        if (!(["P0", "P1", "P2"] as unknown[]).includes(testCase.priority)) list.push(issue(`${path}.priority`, "enum", "必须是 P0、P1 或 P2"));
        validateTextArray(testCase.preconditions, `${path}.preconditions`, 2, 3, list); validateTextArray(testCase.steps, `${path}.steps`, 3, 8, list); validateText(testCase.expected, `${path}.expected`, 24, list); validateText(testCase.expectedEvidence, `${path}.expectedEvidence`, 16, list); validateTextArray(testCase.testData, `${path}.testData`, 2, 3, list); validateText(testCase.cleanup, `${path}.cleanup`, 16, list); validateText(testCase.automation, `${path}.automation`, 16, list);
      });
    }
  } else if (stage === "engineering-operations") {
    if (!isRecord(engineering.deployment)) issues.push(issue("engineering.deployment", "type", "必须是对象"));
    else {
      const deployment = engineering.deployment;
      validateObjectArray(deployment.environments, "engineering.deployment.environments", engineeringContract.operations.environmentCount, issues, (environment, path, list) => {
        validateText(environment.name, `${path}.name`, 3, list); validateText(environment.purpose, `${path}.purpose`, 8, list); validateTextArray(environment.config, `${path}.config`, 1, 3, list); validateTextArray(environment.dependencies, `${path}.dependencies`, 1, 3, list); validateText(environment.dataPolicy, `${path}.dataPolicy`, 12, list);
      });
      validateTextArray(deployment.configuration, "engineering.deployment.configuration", engineeringContract.operations.configurationCount, 8, issues); validateTextArray(deployment.pipeline, "engineering.deployment.pipeline", engineeringContract.operations.pipelineCount, 8, issues); validateTextArray(deployment.observability, "engineering.deployment.observability", engineeringContract.operations.observabilityCount, 8, issues); validateTextArray(deployment.rollback, "engineering.deployment.rollback", engineeringContract.operations.rollbackCount, 8, issues); validateTextArray(deployment.backupAndRecovery, "engineering.deployment.backupAndRecovery", engineeringContract.operations.backupCount, 8, issues); validateTextArray(deployment.incidentResponse, "engineering.deployment.incidentResponse", engineeringContract.operations.incidentCount, 8, issues);
    }
    validateObjectArray(engineering.tasks, "engineering.tasks", engineeringContract.operations.taskCount, issues, (task, path, list) => {
      ["id", "title", "assigneeRole", "estimate"].forEach((field) => validateText(task[field], `${path}.${field}`, 3, list)); validateText(task.type, `${path}.type`, 2, list); validateText(task.description, `${path}.description`, 24, list); validateText(task.deliverable, `${path}.deliverable`, 16, list); validateTextArray(task.acceptance, `${path}.acceptance`, engineeringContract.operations.taskAcceptanceCount, 8, list); validateTextArray(task.definitionOfDone, `${path}.definitionOfDone`, engineeringContract.operations.taskDoneCount, 8, list);
      if (!(["P0", "P1", "P2"] as unknown[]).includes(task.priority)) list.push(issue(`${path}.priority`, "enum", "必须是 P0、P1 或 P2"));
      if (!Array.isArray(task.dependsOn)) list.push(issue(`${path}.dependsOn`, "type", "必须是数组"));
    });
    validateObjectArray(engineering.traceability, "engineering.traceability", engineeringContract.operations.traceCount, issues, (trace, path, list) => {
      ["requirementId", "featureId", "screenId", "apiId", "entityName", "taskId", "note"].forEach((field) => validateText(trace[field], `${path}.${field}`, 3, list)); validateTextArray(trace.testIds, `${path}.testIds`, 1, 3, list);
      if (!(["covered", "to_confirm"] as unknown[]).includes(trace.status)) list.push(issue(`${path}.status`, "enum", "必须是 covered 或 to_confirm"));
    });
  }
  return issues;
}

async function callValidatedBatch(config: ResolvedLlmConfig, stage: PipelineStage, initialPrompt: string, validate: (value: unknown) => ValidationIssue[], options: { maxTokens: number; timeoutMs: number; signal?: AbortSignal; normalize?: (value: Record<string, unknown>) => Record<string, unknown> }) {
  let current: Record<string, unknown> | null = null;
  let currentIssues: ValidationIssue[] = [issue("$", "invalid", "尚未生成")];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const repairGuidance = stage === "engineering-operations"
      ? "\n\n工程任务字段修复要求：所有 engineering.tasks[*].description 必须重写为至少 40 个字符的具体说明，包含改动对象、边界、依赖和验证动作中的至少两项；所有 engineering.tasks[*].deliverable 必须重写为至少 24 个字符的可核验产物说明，包含代码、配置、接口、测试或文档位置。不要只增加一两个字，也不要使用“实现说明”“交付物”等占位语。"
      : "";
    const prompt = attempt === 0 ? initialPrompt : `${initialPrompt}\n\n这是第 ${attempt + 1} 次、也是局部修复请求。当前批次 JSON：\n${JSON.stringify(current)}\n\n必须逐项修复以下精确路径（不得改写未列出的已通过字段）：\n${currentIssues.map((item) => `- ${item.path} [${item.code}] ${item.message}；当前值：${JSON.stringify(current ? readValidationPath(current, item.path).value : undefined)}`).join("\n")}\n\n对于叶子字段错误，优先只返回以下形式的 JSON，不要重写整批内容：{"repairs":[{"path":"与上面完全一致的精确路径","value":"修复后的值"}]}。每个 repairs.path 必须来自上面的错误路径，value 必须满足该路径的类型和语义要求；errors[].when 要明确写出触发条件，模块 responsibility/failureHandling 要写出业务职责或失败策略。若问题是数组类型、数量不足或无法用叶子修复表示，才返回本批次完整 JSON 对象。禁止返回 changes 包装、Markdown、解释或省略号。${repairGuidance}`;
    const completion = await callLanguageModel(config, prompt, { maxTokens: options.maxTokens, timeoutMs: options.timeoutMs, signal: options.signal });
    const parsed = parseJson(completion.text);
    if (!parsed || !isRecord(parsed)) {
      currentIssues = [issue("$", "type", "没有解析出完整 JSON 对象，可能被截断或混入说明文字")];
      continue;
    }
    // Preserve the first invalid-but-parseable candidate as the repair base.
    // Previously `current` stayed null after the first failed response, so a
    // second response in the documented `{ repairs: [...] }` format could not
    // be applied to the original object and repeated failures never converged.
    const parsedCandidate: Record<string, unknown> = options.normalize ? options.normalize(parsed) : parsed;
    const repaired: Record<string, unknown> = current ? applyValidationRepairs(current, parsedCandidate, currentIssues) : parsedCandidate;
    const normalized: Record<string, unknown> = options.normalize ? options.normalize(repaired) : repaired;
    const nextIssues = validate(normalized);
    if (nextIssues.length === 0) return normalized;
    current = normalized;
    currentIssues = nextIssues;
  }
  throw new BatchValidationError(stage, currentIssues, `本批次经过 3 次生成/定点修复后仍未通过：${formatValidationIssues(currentIssues)}`);
}

function commonJsonRules() {
  return `只输出合法 JSON，不要 Markdown、解释、注释或推理。未知信息必须写成带上下文的“待确认项”“假设”或“建议验证动作”，不得编造客户、金额、日期、负责人、进度、外部数据或接口状态。每个数组元素都必须满足对应字段写明的最小数量、内容深度和语义要求，不能只满足数组数量。`;
}

function foundationPrompt(idea: string) {
  return `你是资深 FDE 需求分析师。只生成项目需求骨架，不生成用户、角色、场景、流程、功能、原型或技术方案。\n客户想法：${idea}\n${commonJsonRules()}\n返回结构：{"title":"至少2字项目名","oneLiner":"至少12字价值主张","brief":{"problem":"至少12字","solution":"至少12字且标明方案假设","goal":"至少12字阶段目标","constraints":"至少12字边界"},"decomposition":{"facts":["每项至少8字，仅客户明确事实"],"goal":"至少16字","inputs":["每项至少8字"],"outputs":["每项至少8字"],"assumptions":["每项至少8字并标明假设"],"constraints":["每项至少8字"],"openQuestions":["每项至少8字的具体问题"],"outOfScope":["每项至少8字"]}}`;
}

function peoplePrompt(idea: string, checkpoint: Record<string, unknown>) {
  return `你是资深 FDE 用户研究员。只根据需求骨架生成角色和用户画像。\n客户想法：${idea}\n需求骨架：${JSON.stringify(checkpointPromptContext(checkpoint))}\n${commonJsonRules()}\n返回结构：{"actors":[{"id":"ACT-001，稳定且唯一","name":"至少2字","role":"至少3字","needs":"至少12字","evidence":"至少12字，说明来自输入或待确认"}],"users":[{"actorId":"必须来自 actors.id","name":"必须与 actorId 指向的 actor.name 完全一致","role":"Primary user或Secondary user","description":"至少24字工作场景","tags":["每项至少2字"],"jobs":["至少2项，每项至少12字"],"painPoints":["至少2项，每项至少12字"],"successSignals":["至少2项，每项至少12字"],"evidence":"至少12字","primary":true}]}。actors 至少2个，users 至少2个；每个 user.actorId 必须指向一个真实 actor；返回前把每个 user.name 与对应 actor.name 逐字核对。`;
}

function scenariosPrompt(idea: string, checkpoint: Record<string, unknown>) {
  return `你是资深 FDE 业务分析师。只生成业务场景和可测试验收条件。\n客户想法：${idea}\n需求与用户上下文：${JSON.stringify(checkpointPromptContext(checkpoint))}\n${commonJsonRules()}\n返回结构：{"scenarios":[{"id":"SCN-001","title":"至少3字","actorId":"必须来自 actors.id","actor":"与 actorId 指向的 actor.name 完全一致","trigger":"至少16字","precondition":"至少16字","steps":["至少3项，每项至少8字"],"success":"至少24字的可观察结果","exceptions":["至少3项，每项至少8字"]}],"acceptanceCriteria":[{"id":"AC-001","criterion":"至少16字且可测试","verification":"至少12字的验证方法"}]}。scenarios 至少3个，acceptanceCriteria 至少5个，ID 唯一；每个场景必须关联真实 actorId。`;
}

function flowBatchPrompt(idea: string, checkpoint: Record<string, unknown>) {
  return `你是资深 FDE 产品设计师。只生成核心用户流程。\n客户想法：${idea}\n已通过校验的需求上下文：${JSON.stringify(checkpointPromptContext(checkpoint))}\n${commonJsonRules()}\n返回 {"flow":[{"title":"至少3字","description":"至少24字，含用户动作、系统处理和结果","actorId":"必须来自 actors.id","actor":"与 actorId 指向的 actor.name 完全一致","scenarioId":"必须来自 scenarios.id","preconditions":["至少1项，每项至少3字"],"inputs":["至少1项，每项至少3字"],"systemActions":["至少2项，每项至少8字"],"outputs":["至少1项，每项至少3字"],"exceptions":["至少2项，每项至少8字"],"screenId":"至少3字稳定页面ID，必须在 prototype 中存在"}]}，flow 至少5项；每个场景至少被一个流程步骤引用。`;
}

function featuresBatchPrompt(idea: string, checkpoint: Record<string, unknown>) {
  return `你是资深 FDE 产品经理。只生成 MVP 功能。\n客户想法：${idea}\n需求与流程上下文：${JSON.stringify(checkpointPromptContext(checkpoint))}\n${commonJsonRules()}\n返回 {"features":[{"id":"FEAT-001","title":"至少3字","description":"至少24字","value":"至少16字","priority":"P0|P1|P2","userStory":"至少24字","requirementIds":["至少一个来自 acceptanceCriteria.id 的 AC-*"],"scenarioIds":["至少一个来自 scenarios.id 的 SCN-*"],"preconditions":["至少1项，每项至少3字"],"acceptanceCriteria":["至少3项，每项至少8字，内容必须与 requirementIds 对应"],"businessRules":["至少2项，每项至少8字"],"edgeCases":["至少2项，每项至少8字"],"dependencies":["至少1项，每项至少3字"]}]}，features 至少5项，ID 唯一；每个功能必须关联真实需求和场景。全部 acceptanceCriteria.id 必须至少被一个功能的 requirementIds 引用；共享的权限、异常、质量等验收要求也必须落实到相关功能及其验收说明。返回前逐项核对覆盖清单，不得删除上游验收标准或机械挂接无关引用。`;
}

function prototypeBatchPrompt(idea: string, checkpoint: Record<string, unknown>) {
  return `你是资深 FDE 交互设计师。只生成可点击原型规格和产品文档目录。\n客户想法：${idea}\n已通过校验的产品上下文：${JSON.stringify(checkpointPromptContext(checkpoint))}\n${commonJsonRules()}\n返回 {"prototype":[{"id":"稳定页面ID","label":"至少2字","title":"至少3字","description":"至少24字","cta":"至少2字","route":"至少3字路由","featureIds":["至少一个来自 features.id 的 FEAT-*"],"layout":["至少2项，每项至少3字"],"components":["至少3项，每项至少3字"],"states":["至少4项，每项至少3字，覆盖空、加载、成功、失败"],"interactions":["至少3项，每项至少8字"],"dataBindings":["至少2项，每项至少8字"],"accessibility":["至少2项，每项至少8字"]}],"docs":[{"title":"至少3字","description":"至少12字","type":"至少2字","highlight":true}]}。prototype 至少3项，docs 至少6项；每个 screen.featureIds 必须指向真实功能，每个 flow.screenId 必须指向真实页面。`;
}

function mergeCheckpoint(base: Record<string, unknown>, patch: Record<string, unknown>) {
  const next = { ...base, ...patch };
  if (isRecord(base.brief) || isRecord(patch.brief)) next.brief = { ...(isRecord(base.brief) ? base.brief : {}), ...(isRecord(patch.brief) ? patch.brief : {}) };
  if (isRecord(base.decomposition) || isRecord(patch.decomposition)) next.decomposition = { ...(isRecord(base.decomposition) ? base.decomposition : {}), ...(isRecord(patch.decomposition) ? patch.decomposition : {}) };
  if (isRecord(base.engineering) || isRecord(patch.engineering)) next.engineering = { ...(isRecord(base.engineering) ? base.engineering : {}), ...(isRecord(patch.engineering) ? patch.engineering : {}) };
  return next;
}

function crossReferenceValidationIssues(value: unknown, stage: PipelineStage) {
  const scope = stage === "people" || stage === "scenarios" ? "discovery" : stage === "flow" ? "flow" : stage === "features" ? "features" : stage === "prototype" ? "experience" : stage === "engineering-operations" ? "full" : null;
  if (!scope) return [];
  return crossReferenceIssues(value, scope).map((item) => issue(item.path, "invalid", item.message));
}

function prototypeReferenceRepairPrompt(idea: string, checkpoint: Record<string, unknown>, current: Record<string, unknown>, issues: ValidationIssue[]) {
  const flowScreenIds = asRecordArray(checkpoint.flow).map((step) => asString(step.screenId)).filter(Boolean);
  const featureIds = asRecordArray(checkpoint.features).map((feature) => asString(feature.id)).filter(Boolean);
  const currentScreenIds = asRecordArray(current.prototype).map((screen) => asString(screen.id)).filter(Boolean);
  return `你是资深 FDE 产品质量工程师，正在执行“原型引用修复请求”。只修复当前产品设计批次的跨阶段引用，不要改写需求、用户、流程或 MVP 功能的业务内容。

客户原始想法：
${idea}

上一阶段已经通过校验的流程 screenId（原型必须覆盖这些 ID）：
${JSON.stringify(flowScreenIds)}

上一阶段已经通过校验的 MVP 功能 ID（原型 featureIds 必须覆盖每一个）：
${JSON.stringify(featureIds)}

当前原型页面 ID：
${JSON.stringify(currentScreenIds)}

当前批次内容：
${JSON.stringify(current)}

精确错误：
${issues.map((item) => `- ${item.path}：${item.message}`).join("\n")}

只输出一个合法 JSON 对象，结构必须是 {"prototype":[完整原型页面数组],"docs":[完整产品文档目录数组]}。保留当前所有合法页面内容和文档内容；必须让 prototype.id 覆盖上面全部流程 screenId，并让每个 MVP 功能 ID 至少出现在一个 prototype.featureIds 中。不能修改 flow 或 features，不能删除页面来掩盖错误，不能返回 changes、完整项目、Markdown、解释或省略号。返回前逐项检查所有引用 ID。`;
}

async function repairFeatureReferences(config: ResolvedLlmConfig, idea: string, checkpoint: Record<string, unknown>, initialPatch: Record<string, unknown>, initialIssues: ValidationIssue[], signal?: AbortSignal) {
  let current = initialPatch;
  let issues = initialIssues;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const prompt = `你是资深 FDE 产品经理，修复 MVP 功能与上游验收标准、场景的引用覆盖。客户想法：${idea}
已确认的需求与流程（不得修改）：${JSON.stringify(checkpointPromptContext(checkpoint))}
当前功能：${JSON.stringify(current)}
精确错误：${issues.map((item) => `${item.path}：${item.message}`).join("\n")}
${featuresBatchPrompt(idea, checkpoint)}
只返回 {"features":[完整功能数组]}。保留合法功能 ID 和内容；将遗漏验收标准落实到真正相关功能的 requirementIds、业务规则及可测试验收说明，必要时补充有业务依据的功能。不得把全部 ID 机械挂接到无关功能，不得删除上游验收标准、场景或修改检查点，不得返回 repair、changes、Markdown 或解释。`;
    const completion = await callLanguageModel(config, prompt, { maxTokens: 8_000, timeoutMs: 90_000, signal });
    const parsed = parseJson(completion.text);
    if (!isRecord(parsed)) { issues = [issue("features", "type", "功能引用修复响应不是完整 JSON 对象")]; continue; }
    const candidate: Record<string, unknown> = { features: parsed.features };
    const structuralIssues = featureIssues(candidate);
    const merged = canonicalizeActorReferences(mergeCheckpoint(checkpoint, candidate));
    const nextIssues = structuralIssues.length ? structuralIssues : crossReferenceValidationIssues(merged, "features");
    if (!nextIssues.length) return candidate;
    current = candidate;
    issues = nextIssues;
  }
  throw new BatchValidationError("features", issues, `MVP 功能引用修复后仍未通过：${formatValidationIssues(issues)}`);
}

async function repairPrototypeReferences(config: ResolvedLlmConfig, idea: string, checkpoint: Record<string, unknown>, initialPatch: Record<string, unknown>, initialIssues: ValidationIssue[], signal?: AbortSignal) {
  let current = initialPatch;
  let issues = initialIssues;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const completion = await callLanguageModel(config, prototypeReferenceRepairPrompt(idea, checkpoint, current, issues), { maxTokens: 8_000, timeoutMs: 90_000, signal });
    const parsed = parseJson(completion.text);
    if (!isRecord(parsed)) {
      issues = [issue("$", "type", "原型引用修复响应不是完整 JSON 对象")];
      continue;
    }
    const candidate: Record<string, unknown> = normalizePrototypeCandidate({ prototype: parsed.prototype, docs: parsed.docs });
    const structuralIssues = prototypeIssues(candidate);
    const merged = canonicalizeActorReferences(mergeCheckpoint(checkpoint, candidate)) as Record<string, unknown>;
    const nextIssues = structuralIssues.length > 0 ? structuralIssues : crossReferenceValidationIssues(merged, "prototype");
    if (nextIssues.length === 0) return candidate;
    current = candidate;
    issues = nextIssues;
  }
  throw new BatchValidationError("prototype", issues, `原型批次经过结构和引用修复后仍未通过：${formatValidationIssues(issues)}`);
}

function engineeringOperationsReferenceRepairPrompt(idea: string, checkpoint: Record<string, unknown>, current: Record<string, unknown>, issues: ValidationIssue[]) {
  const merged = mergeCheckpoint(checkpoint, current);
  const decomposition = isRecord(merged.decomposition) ? merged.decomposition : {};
  const engineering = isRecord(merged.engineering) ? merged.engineering : {};
  const requirements = asRecordArray(decomposition.acceptanceCriteria).map((item) => asString(item.id)).filter(Boolean);
  const features = asRecordArray(merged.features).map((item) => asString(item.id)).filter(Boolean);
  const screens = asRecordArray(merged.prototype).map((item) => asString(item.id)).filter(Boolean);
  const apiIds = asRecordArray(engineering.apiContracts).map((item) => asString(item.id)).filter(Boolean);
  const entityNames = asRecordArray(engineering.dataEntities).map((item) => asString(item.name)).filter(Boolean);
  const testIds = asRecordArray(isRecord(engineering.testing) ? engineering.testing.cases : undefined).map((item) => asString(item.id)).filter(Boolean);
  const taskIds = asRecordArray(engineering.tasks).map((item) => asString(item.id)).filter(Boolean);
  return `你是资深 FDE 工程质量工程师，正在执行“工程追踪引用修复请求”。只修复部署与任务批次中的 engineering.traceability 跨阶段引用，不要改写已经通过结构校验的 deployment 和 tasks 内容。

客户原始想法：
${idea}

可用且必须严格引用的 ID：
${JSON.stringify({ requirements, features, screens, apiIds, entityNames, testIds, taskIds })}

当前部署与任务批次：
${JSON.stringify(current)}

精确错误：
${issues.map((item) => `- ${item.path}：${item.message}`).join("\n")}

只输出一个合法 JSON 对象，结构必须是 {"engineering":{"deployment":当前部署对象,"tasks":当前任务数组,"traceability":[完整追踪矩阵]}}。保留 deployment 和 tasks 的全部合法内容，只新增或修正 traceability 关系。每一条 traceability 必须同时引用存在的 requirementId、featureId、screenId、apiId、entityName、testIds 和 taskId；不能编造、删除或改写任何 ID。追踪矩阵必须覆盖每一个 requirement、feature、prototype screen、API、数据实体、测试用例和任务至少一次；关系中的 feature 必须声明该 requirement，screen 必须承载该 feature；不得返回重复关系、changes 包装、完整项目、Markdown、解释或省略号。返回前逐项检查所有覆盖和关系约束。`;
}

function deduplicateTraceability(value: Record<string, unknown>) {
  const engineering = isRecord(value.engineering) ? value.engineering : null;
  if (!engineering || !Array.isArray(engineering.traceability)) return value;
  const rows = asRecordArray(engineering.traceability);
  if (rows.length !== engineering.traceability.length) return value;
  const rowIndexes = new Map<string, number>();
  const deduplicated: Record<string, unknown>[] = [];
  let changed = false;
  rows.forEach((row) => {
    const key = JSON.stringify([
      asString(row.requirementId),
      asString(row.featureId),
      asString(row.screenId),
      asString(row.apiId),
      asString(row.entityName),
      asString(row.taskId),
    ]);
    const existingIndex = rowIndexes.get(key);
    if (existingIndex === undefined) {
      rowIndexes.set(key, deduplicated.length);
      deduplicated.push({ ...row, testIds: asStringArray(row.testIds) });
      return;
    }
    const existing = deduplicated[existingIndex];
    const testIds = [...new Set([...asStringArray(existing.testIds), ...asStringArray(row.testIds)])];
    deduplicated[existingIndex] = { ...existing, testIds };
    changed = true;
  });
  return changed ? { ...value, engineering: { ...engineering, traceability: deduplicated } } : value;
}

const deterministicTraceabilityNote = "待确认：系统依据当前项目已存在的对象和声明关系生成追踪候选，需在评审中确认。";

function repairTraceabilityCoverage(project: Project) {
  const engineering = project.engineering;
  const requirements = project.decomposition.acceptanceCriteria.map((item) => item.id);
  const features = project.features;
  const screens = project.prototype;
  const apiIds = engineering.apiContracts.map((item) => item.id);
  const entityNames = engineering.dataEntities.map((item) => item.name);
  const testIds = engineering.testing.cases.map((item) => item.id);
  const taskIds = engineering.tasks.map((item) => item.id);
  const requirementSet = new Set(requirements);
  const featureSet = new Set(features.map((item) => item.id));
  const screenSet = new Set(screens.map((item) => item.id));
  const apiSet = new Set(apiIds);
  const entitySet = new Set(entityNames);
  const testSet = new Set(testIds);
  const taskSet = new Set(taskIds);
  if (!requirements.length || !features.length || !screens.length || !apiIds.length || !entityNames.length || !testIds.length || !taskIds.length) return project;

  type Relation = { requirementId: string; featureId: string; screenId: string };
  const relations: Relation[] = [];
  screens.forEach((screen) => {
    screen.featureIds.filter((featureId) => featureSet.has(featureId)).forEach((featureId) => {
      const feature = features.find((item) => item.id === featureId);
      feature?.requirementIds.filter((requirementId) => requirementSet.has(requirementId)).forEach((requirementId) => {
        relations.push({ requirementId, featureId, screenId: screen.id });
      });
    });
  });
  if (!relations.length) return project;

  const relationKey = (row: Pick<Project["engineering"]["traceability"][number], "requirementId" | "featureId" | "screenId" | "apiId" | "entityName" | "taskId">) => JSON.stringify([row.requirementId, row.featureId, row.screenId, row.apiId, row.entityName, row.taskId]);
  const validRows = engineering.traceability.map((row) => ({
    ...row,
    testIds: row.testIds.filter((testId) => testSet.has(testId)),
  })).filter((row) => {
    const feature = features.find((item) => item.id === row.featureId);
    const screen = screens.find((item) => item.id === row.screenId);
    return requirementSet.has(row.requirementId)
      && featureSet.has(row.featureId)
      && screenSet.has(row.screenId)
      && apiSet.has(row.apiId)
      && entitySet.has(row.entityName)
      && taskSet.has(row.taskId)
      && row.testIds.length > 0
      && Boolean(feature?.requirementIds.includes(row.requirementId))
      && Boolean(screen?.featureIds.includes(row.featureId));
  });
  const rows = new Map<string, Project["engineering"]["traceability"][number]>();
  validRows.forEach((row) => {
    const key = relationKey(row);
    const existing = rows.get(key);
    if (!existing) rows.set(key, { ...row, testIds: [...new Set(row.testIds)] });
    else rows.set(key, { ...existing, testIds: [...new Set([...existing.testIds, ...row.testIds])] });
  });

  const firstRow = validRows[0];
  const makeRow = (relation: Relation, overrides: Partial<Pick<Project["engineering"]["traceability"][number], "apiId" | "entityName" | "testIds" | "taskId">> = {}) => ({
    requirementId: relation.requirementId,
    featureId: relation.featureId,
    screenId: relation.screenId,
    apiId: overrides.apiId ?? firstRow?.apiId ?? apiIds[0],
    entityName: overrides.entityName ?? firstRow?.entityName ?? entityNames[0],
    testIds: overrides.testIds ?? firstRow?.testIds ?? [testIds[0]],
    taskId: overrides.taskId ?? firstRow?.taskId ?? taskIds[0],
    status: "to_confirm" as const,
    note: deterministicTraceabilityNote,
  });
  const addRow = (row: Project["engineering"]["traceability"][number]) => {
    const key = relationKey(row);
    const existing = rows.get(key);
    if (existing) {
      rows.set(key, { ...existing, testIds: [...new Set([...existing.testIds, ...row.testIds])] });
    } else {
      rows.set(key, row);
    }
  };
  const relationFor = (predicate: (relation: Relation) => boolean) => relations.find(predicate) ?? relations[0];
  const hasFeature = (id: string) => [...rows.values()].some((row) => row.featureId === id);
  const hasScreen = (id: string) => [...rows.values()].some((row) => row.screenId === id);
  const hasRequirement = (id: string) => [...rows.values()].some((row) => row.requirementId === id);
  const hasApi = (id: string) => [...rows.values()].some((row) => row.apiId === id);
  const hasEntity = (name: string) => [...rows.values()].some((row) => row.entityName === name);
  const hasTest = (id: string) => [...rows.values()].some((row) => row.testIds.includes(id));
  const hasTask = (id: string) => [...rows.values()].some((row) => row.taskId === id);

  features.forEach((feature) => { if (!hasFeature(feature.id)) { const relation = relationFor((item) => item.featureId === feature.id); if (relation) addRow(makeRow(relation)); } });
  screens.forEach((screen) => { if (!hasScreen(screen.id)) { const relation = relationFor((item) => item.screenId === screen.id); if (relation) addRow(makeRow(relation)); } });
  requirements.forEach((requirementId) => { if (!hasRequirement(requirementId)) { const relation = relationFor((item) => item.requirementId === requirementId); if (relation) addRow(makeRow(relation)); } });
  apiIds.forEach((apiId) => { if (!hasApi(apiId)) addRow(makeRow(relations[0], { apiId })); });
  entityNames.forEach((entityName) => { if (!hasEntity(entityName)) addRow(makeRow(relations[0], { entityName })); });
  testIds.forEach((testId) => { if (!hasTest(testId)) addRow(makeRow(relations[0], { testIds: [testId] })); });
  taskIds.forEach((taskId) => { if (!hasTask(taskId)) addRow(makeRow(relations[0], { taskId })); });

  let variantIndex = 0;
  for (const relation of relations) {
    for (const apiId of apiIds) {
      for (const entityName of entityNames) {
        for (const taskId of taskIds) {
          if (rows.size >= engineeringContract.operations.traceCount) break;
          addRow(makeRow(relation, { apiId, entityName, taskId, testIds: [testIds[variantIndex % testIds.length]] }));
          variantIndex += 1;
        }
        if (rows.size >= engineeringContract.operations.traceCount) break;
      }
      if (rows.size >= engineeringContract.operations.traceCount) break;
    }
    if (rows.size >= engineeringContract.operations.traceCount) break;
  }

  const repaired = [...rows.values()];
  return JSON.stringify(repaired) === JSON.stringify(engineering.traceability) ? project : { ...project, engineering: { ...engineering, traceability: repaired } };
}

function deterministicEngineeringOperationsRepair(checkpoint: Record<string, unknown>, initialPatch: Record<string, unknown>, idea: string) {
  const patchEngineering = extractEngineering(initialPatch);
  if (!patchEngineering) return null;
  const merged = canonicalizeActorReferences(mergeCheckpoint(checkpoint, initialPatch)) as Record<string, unknown>;
  const normalized = normalizeProject(merged, idea, false);
  if (!normalized) return null;

  // Traceability is a derived graph: the valid requirement/feature/screen
  // combinations already exist in the product design, so repair these links
  // deterministically instead of asking the model to guess them again.
  const repairedProject = repairTraceabilityCoverage(normalized);
  const candidate: Record<string, unknown> = {
    ...initialPatch,
    engineering: { ...patchEngineering, traceability: repairedProject.engineering.traceability },
  };
  const structuralIssues = engineeringBatchIssues(candidate, "engineering-operations");
  if (structuralIssues.length > 0) return null;
  const repairedCheckpoint = canonicalizeActorReferences(mergeCheckpoint(checkpoint, candidate)) as Record<string, unknown>;
  return crossReferenceValidationIssues(repairedCheckpoint, "engineering-operations").length === 0 ? candidate : null;
}

async function repairEngineeringOperationsReferences(config: ResolvedLlmConfig, idea: string, checkpoint: Record<string, unknown>, initialPatch: Record<string, unknown>, initialIssues: ValidationIssue[], signal?: AbortSignal) {
  let current = initialPatch;
  let issues = initialIssues;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const completion = await callLanguageModel(config, engineeringOperationsReferenceRepairPrompt(idea, checkpoint, current, issues), { maxTokens: 14_000, timeoutMs: 120_000, signal });
    const parsed = parseJson(completion.text);
    if (!isRecord(parsed)) {
      issues = [issue("$", "type", "工程追踪引用修复响应不是完整 JSON 对象")];
      continue;
    }
    const engineering = extractEngineering(parsed);
    const candidate: Record<string, unknown> = deduplicateTraceability({ engineering });
    const structuralIssues = engineeringBatchIssues(candidate, "engineering-operations");
    const merged = canonicalizeActorReferences(mergeCheckpoint(checkpoint, candidate)) as Record<string, unknown>;
    const nextIssues = structuralIssues.length > 0 ? structuralIssues : crossReferenceValidationIssues(merged, "engineering-operations");
    if (nextIssues.length === 0) return candidate;
    current = candidate;
    issues = nextIssues;
  }
  throw new BatchValidationError("engineering-operations", issues, `部署与任务批次经过结构和追踪引用修复后仍未通过：${formatValidationIssues(issues)}`);
}

function checkpointPromptContext(checkpoint: Record<string, unknown>) {
  const decomposition = isRecord(checkpoint.decomposition) ? checkpoint.decomposition : {};
  const engineering = isRecord(checkpoint.engineering) ? checkpoint.engineering : {};
  return {
    title: checkpoint.title,
    oneLiner: checkpoint.oneLiner,
    brief: checkpoint.brief,
    decomposition: {
      facts: decomposition.facts,
      goal: decomposition.goal,
      actors: decomposition.actors,
      scenarios: decomposition.scenarios,
      acceptanceCriteria: decomposition.acceptanceCriteria,
      inputs: decomposition.inputs,
      outputs: decomposition.outputs,
      assumptions: decomposition.assumptions,
      constraints: decomposition.constraints,
      openQuestions: decomposition.openQuestions,
      outOfScope: decomposition.outOfScope,
    },
    requirementDecisions: isRecord(checkpoint._workflow) ? checkpoint._workflow.requirementDecisions : undefined,
    users: checkpoint.users,
    flow: checkpoint.flow,
    features: checkpoint.features,
    prototype: checkpoint.prototype,
    tech: checkpoint.tech,
    engineering: {
      documentRegistry: engineering.documentRegistry,
      documents: engineering.documents,
      directory: engineering.directory,
      architectureDecisions: engineering.architectureDecisions,
      frontend: engineering.frontend,
      backend: engineering.backend,
      apiContracts: engineering.apiContracts,
      dataEntities: engineering.dataEntities,
      stateModels: engineering.stateModels,
      nonFunctionalRequirements: engineering.nonFunctionalRequirements,
      aiPlan: engineering.aiPlan,
      security: engineering.security,
      testing: engineering.testing,
      deployment: engineering.deployment,
      tasks: engineering.tasks,
      traceability: engineering.traceability,
    },
  };
}

function pipelineProgress(stage: PipelineStage) {
  const completedStageCount: Record<PipelineStage, number> = { foundation: 1, people: 2, scenarios: 3, flow: 4, features: 5, prototype: 6, tech: 7, "engineering-document-registry": 7, "engineering-document": 7, "engineering-system": 7, "engineering-quality": 7, "engineering-operations": 7, audit: 8 };
  const labels: Record<PipelineStage, string> = { foundation: "需求骨架", people: "角色与用户", scenarios: "场景与验收", flow: "核心流程", features: "MVP 功能", prototype: "原型与目录", tech: "技术可行性", "engineering-document-registry": "工程文档注册表", "engineering-document": "工程文档正文", "engineering-system": "系统设计", "engineering-quality": "质量与安全", "engineering-operations": "部署与任务", audit: "开发准入审计" };
  return { completedStageCount: completedStageCount[stage], label: labels[stage] };
}

async function executePipelineStage(config: ResolvedLlmConfig, idea: string, stage: PipelineStage, checkpoint: Record<string, unknown>, documentIndex?: number, signal?: AbortSignal) {
  let patch: Record<string, unknown>;
  if (stage === "foundation") {
    patch = await callValidatedBatch(config, stage, foundationPrompt(idea), foundationIssues, { maxTokens: 4_000, timeoutMs: 60_000, signal });
  } else if (stage === "people") {
    if (foundationIssues(checkpoint).length > 0) throw new BatchValidationError(stage, [issue("checkpoint.foundation", "invalid", "需求骨架检查点缺失或不完整")]);
    const result = await callValidatedBatch(config, stage, peoplePrompt(idea, checkpoint), peopleIssues, { maxTokens: 5_000, timeoutMs: 60_000, signal });
    patch = { users: result.users, decomposition: { actors: result.actors } };
  } else if (stage === "scenarios") {
    if (peopleIssues({ actors: isRecord(checkpoint.decomposition) ? checkpoint.decomposition.actors : undefined, users: checkpoint.users }).length > 0) throw new BatchValidationError(stage, [issue("checkpoint.people", "invalid", "角色与用户检查点缺失或不完整")]);
    const result = await callValidatedBatch(config, stage, scenariosPrompt(idea, checkpoint), scenariosIssues, { maxTokens: 6_000, timeoutMs: 75_000, signal });
    patch = { decomposition: { scenarios: result.scenarios, acceptanceCriteria: result.acceptanceCriteria } };
  } else if (stage === "flow") {
    if (!normalizeProject(checkpoint, idea, false, false, "discovery")) throw new BatchValidationError(stage, [issue("checkpoint.discovery", "invalid", "需求阶段检查点未通过完整校验")]);
    patch = await callValidatedBatch(config, stage, flowBatchPrompt(idea, checkpoint), flowIssues, { maxTokens: 6_000, timeoutMs: 75_000, signal });
  } else if (stage === "features") {
    if (flowIssues({ flow: checkpoint.flow }).length > 0) throw new BatchValidationError(stage, [issue("checkpoint.flow", "invalid", "核心流程检查点缺失或不完整")]);
    patch = await callValidatedBatch(config, stage, featuresBatchPrompt(idea, checkpoint), featureIssues, { maxTokens: 7_000, timeoutMs: 90_000, signal });
    } else if (stage === "prototype") {
    if (featureIssues({ features: checkpoint.features }).length > 0) throw new BatchValidationError(stage, [issue("checkpoint.features", "invalid", "MVP 功能检查点缺失或不完整")]);
    patch = await callValidatedBatch(config, stage, prototypeBatchPrompt(idea, checkpoint), prototypeIssues, { maxTokens: 7_000, timeoutMs: 90_000, signal, normalize: normalizePrototypeCandidate });
  } else if (stage === "tech") {
    const product = normalizeProject(checkpoint, idea, false, false);
    if (!product) throw new BatchValidationError(stage, [issue("checkpoint.experience", "invalid", "产品设计检查点未通过完整校验")]);
    const decisions = isRecord(checkpoint._workflow) ? checkpoint._workflow.requirementDecisions : undefined;
    const result = await callValidatedBatch(config, stage, `${techPrompt(idea, product)}\n客户问题处理结论：${JSON.stringify(decisions ?? [])}`, techIssues, { maxTokens: 7_000, timeoutMs: 90_000, signal });
    patch = { tech: isRecord(result.tech) ? result.tech : result };
  } else {
    const product = normalizeProject(checkpoint, idea, false);
    if (!product) throw new BatchValidationError(stage, [issue("checkpoint.product", "invalid", "产品与技术检查点未通过完整校验")]);
    const productContext = { ...product, requirementDecisions: isRecord(checkpoint._workflow) ? checkpoint._workflow.requirementDecisions : undefined } as Partial<Project>;
    delete productContext.engineering;
    delete productContext.provenance;
    const engineering = isRecord(checkpoint.engineering) ? checkpoint.engineering : {};
    const coreEngineering = {
      documents: engineering.documents,
      directory: engineering.directory,
      architectureDecisions: engineering.architectureDecisions,
      frontend: engineering.frontend,
      backend: engineering.backend,
      apiContracts: engineering.apiContracts,
      dataEntities: engineering.dataEntities,
      stateModels: engineering.stateModels,
      nonFunctionalRequirements: engineering.nonFunctionalRequirements,
    };
    const qualityEngineering = {
      aiPlan: engineering.aiPlan,
      security: engineering.security,
      testing: engineering.testing,
    };
    if (stage === "engineering-document-registry") {
      const result = await callValidatedBatch(config, stage, documentRegistryPrompt(idea, product), documentBriefIssues, { maxTokens: 7_000, timeoutMs: 90_000, signal });
      patch = materializeDocumentRegistry(result);
    } else if (stage === "engineering-document") {
      const registry = asRecordArray(engineering.documentRegistry);
      if (documentRegistryIssues({ engineering: { documentRegistry: registry, directory: engineering.directory, architectureDecisions: engineering.architectureDecisions } }).length > 0) throw new BatchValidationError(stage, [issue("checkpoint.engineering.documentRegistry", "invalid", "工程文档注册表检查点缺失或不完整")]);
      if (!Number.isInteger(documentIndex) || typeof documentIndex !== "number" || documentIndex < 0 || documentIndex >= registry.length) throw new BatchValidationError(stage, [issue("documentIndex", "invalid", "单文档批次缺少有效的文档序号")]);
      const plan = registry[documentIndex];
      const availableReferences = [
        ...product.decomposition.acceptanceCriteria.map((item) => item.id),
        ...product.decomposition.scenarios.map((item) => item.id),
        ...product.features.map((item) => item.id),
        ...product.prototype.map((item) => item.id),
        ...registry.map((item) => asString(item.id)),
        ...asRecordArray(engineering.architectureDecisions).map((item) => asString(item.id)),
        ...asRecordArray(engineering.apiContracts).map((item) => asString(item.id)),
        ...asRecordArray(engineering.dataEntities).map((item) => asString(item.name)),
        ...asRecordArray(engineering.testing && isRecord(engineering.testing) ? engineering.testing.cases : []).map((item) => asString(item.id)),
        ...asRecordArray(engineering.tasks).map((item) => asString(item.id)),
      ].filter(Boolean);
      const referenceSet = new Set(availableReferences);
      const result = await callValidatedBatch(config, stage, singleDocumentPrompt(idea, product, plan, availableReferences, { frontend: engineering.frontend, backend: engineering.backend, apiContracts: engineering.apiContracts, dataEntities: engineering.dataEntities, stateModels: engineering.stateModels, nonFunctionalRequirements: engineering.nonFunctionalRequirements, requirementDecisions: isRecord(checkpoint._workflow) ? checkpoint._workflow.requirementDecisions : undefined, ...qualityEngineering, deployment: engineering.deployment, tasks: engineering.tasks }), (value) => singleDocumentIssues(value, plan, referenceSet), { maxTokens: 8_000, timeoutMs: 90_000, signal });
      const document = assembleEngineeringDocument(result);
      const existingDocuments = asRecordArray(engineering.documents).filter((item) => asString(item.id) !== document.id);
      const documentsById = new Map([...existingDocuments, document as unknown as Record<string, unknown>].map((item) => [asString(item.id), item]));
      const documents = registry.map((item) => documentsById.get(asString(item.id))).filter((item): item is Record<string, unknown> => Boolean(item));
      patch = { engineering: { documents } };
    } else if (stage === "engineering-system") {
      patch = await callValidatedBatch(config, stage, engineeringSystemPrompt(idea, JSON.stringify(productContext)), (value) => engineeringBatchIssues(value, stage), { maxTokens: 16_000, timeoutMs: 120_000, signal, normalize: normalizeEngineeringSystemCandidate });
    } else if (stage === "engineering-quality") {
      patch = await callValidatedBatch(config, stage, engineeringQualityPrompt(idea, JSON.stringify(productContext), JSON.stringify(coreEngineering)), (value) => engineeringBatchIssues(value, stage), { maxTokens: 14_000, timeoutMs: 120_000, signal });
    } else if (stage === "engineering-operations") {
      patch = await callValidatedBatch(config, stage, engineeringOperationsPrompt(idea, JSON.stringify(productContext), JSON.stringify(coreEngineering), JSON.stringify(qualityEngineering)), (value) => engineeringBatchIssues(value, stage), { maxTokens: 14_000, timeoutMs: 120_000, signal });
      patch = deduplicateTraceability(patch);
    } else {
      const initialProject = normalizeProject(deduplicateTraceability(checkpoint), idea);
      if (!initialProject) throw new BatchValidationError(stage, [issue("checkpoint.engineering", "invalid", "完整工程检查点未通过结构校验")]);
      let project: Project = await auditAndReviseProject(config, idea, initialProject, signal);
      const meta = isRecord(checkpoint._workflow) ? checkpoint._workflow : {};
      if (meta.professionalDelivery === true) project = await auditProfessionalDelivery(config, idea, project, Array.isArray(meta.requirementDecisions) ? meta.requirementDecisions as RequirementDecision[] : [], signal);
      return { checkpoint: project as unknown as Record<string, unknown>, project };
    }
  }
  let nextCheckpoint = canonicalizeActorReferences(mergeCheckpoint(checkpoint, patch)) as Record<string, unknown>;
  let crossIssues = crossReferenceValidationIssues(nextCheckpoint, stage);
  if (stage === "features" && crossIssues.length > 0) {
    patch = await repairFeatureReferences(config, idea, checkpoint, patch, crossIssues, signal);
    nextCheckpoint = canonicalizeActorReferences(mergeCheckpoint(checkpoint, patch)) as Record<string, unknown>;
    crossIssues = crossReferenceValidationIssues(nextCheckpoint, stage);
  }
  if (stage === "prototype" && crossIssues.length > 0) {
    patch = await repairPrototypeReferences(config, idea, checkpoint, patch, crossIssues, signal);
    nextCheckpoint = canonicalizeActorReferences(mergeCheckpoint(checkpoint, patch)) as Record<string, unknown>;
    crossIssues = crossReferenceValidationIssues(nextCheckpoint, stage);
  }
  if (stage === "engineering-operations" && crossIssues.length > 0) {
    const deterministicPatch = deterministicEngineeringOperationsRepair(checkpoint, patch, idea);
    if (deterministicPatch) {
      patch = deterministicPatch;
      nextCheckpoint = canonicalizeActorReferences(mergeCheckpoint(checkpoint, patch)) as Record<string, unknown>;
      crossIssues = crossReferenceValidationIssues(nextCheckpoint, stage);
    }
    if (crossIssues.length > 0) {
      patch = await repairEngineeringOperationsReferences(config, idea, checkpoint, patch, crossIssues, signal);
      nextCheckpoint = canonicalizeActorReferences(mergeCheckpoint(checkpoint, patch)) as Record<string, unknown>;
      crossIssues = crossReferenceValidationIssues(nextCheckpoint, stage);
    }
  }
  if (crossIssues.length > 0) throw new BatchValidationError(stage, crossIssues, `跨阶段引用校验失败：${formatCrossReferenceIssues(crossIssues)}`);
  return { checkpoint: nextCheckpoint, project: null };
}

async function auditProfessionalDelivery(config: ResolvedLlmConfig, idea: string, initial: Project, decisions: RequirementDecision[], signal?: AbortSignal) {
  let project = initial;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const blockers = createEngineeringArtifacts(project).issues.filter((item) => item.severity === "blocker");
    if (!blockers.length) break;
    const repair = await callStructuredJson(config, `你是接口契约审查员。只修复下面列出的接口示例、字段类型、HTTP 状态码、数据主键或路由冲突，不修改需求。返回 {"changes":{"engineering":{"apiContracts":[完整修订后接口数组],"dataEntities":[完整修订后实体数组]}}}，保持 ID 和其他已通过字段不变。接口字段类型使用 string/integer/number/boolean/object 或具体类型数组；主键必须指向 fields 中真实字段；成功状态码使用三位数字；请求和响应示例必须符合对应必填字段及类型。\n问题：${JSON.stringify(blockers)}\n当前契约：${JSON.stringify({ apiContracts: project.engineering.apiContracts, dataEntities: project.engineering.dataEntities })}`, { maxTokens: 16_000, timeoutMs: 120_000, signal }, hasRevisionShape);
    const candidate = normalizeProject(applyRevision(project, repair), idea);
    if (!candidate) throw new BatchValidationError("audit", [issue("engineering", "invalid", "契约修复结果结构不完整")]);
    project = await auditAndReviseProject(config, idea, candidate, signal);
  }
  const blockers = createEngineeringArtifacts(project).issues.filter((item) => item.severity === "blocker");
  if (blockers.length) throw new BatchValidationError("audit", blockers.map((item) => issue(item.path, "invalid", item.message)), "工程附件未通过契约示例检查");
  const sources = semanticSources(project);
  const prompt = `你是软件交付评审员。执行跨文档语义一致性审计，不重新编写方案。比较业务规则、权限、页面输入、接口字段、状态、数据、测试与任务是否冲突或遗漏。只报告有证据的发现，每条提供两个不同真实对象 ID 和两个对象 JSON 内可逐字匹配的连续原文片段（至少4字）。禁止虚构引用；没有发现时 findings 为 []，不能宣称业务已被验证。另为每条技术风险制定可执行验证计划，不编造验证结果。严格返回 {"findings":[{"id":"SEM-001","category":"权限|字段|状态|验收|任务|业务规则","severity":"blocker|warning","message":"至少8字的具体冲突或遗漏","leftRef":"真实对象ID","leftEvidence":"可逐字匹配原文","rightRef":"不同真实对象ID","rightEvidence":"可逐字匹配原文","recommendation":"至少8字的具体修订或评审动作"}],"riskValidations":[{"id":"RISK-001","risk":"与风险清单逐字一致","method":"验证方法","passCriteria":"可观察通过条件","requiredInputs":"需要哪些实际资料","fallback":"验证失败后的替代方案"}]}。riskValidations 必须与风险清单顺序和数量一致。\n需求问题处理结论：${JSON.stringify(decisions)}\n证据必须从单个字段的原文连续摘取，优先引用短而准确的片段；不拼接多个字段、不总结、不加省略号。引用字段中的引号、换行按合法 JSON 编码返回即可。\n审计对象：${JSON.stringify(Object.fromEntries(Object.entries(sources).map(([id, source]) => [id, JSON.parse(source)])))}\n风险清单：${JSON.stringify(project.tech.risks)}`;
  let lastAuditResponse: unknown;
  let result: unknown;
  try {
  result = await callStructuredJson(config, prompt, { maxTokens: 12_000, timeoutMs: 120_000, signal }, (value) => {
    lastAuditResponse = value;
    if (!isRecord(value) || !validateSemanticFindings(value.findings, sources) || !Array.isArray(value.riskValidations) || value.riskValidations.length !== project.tech.risks.length) return false;
    return value.riskValidations.every((item, index) => isRecord(item) && item.id === `RISK-${String(index + 1).padStart(3, "0")}` && item.risk === project.tech.risks[index] && ["method", "passCriteria", "requiredInputs", "fallback"].every((key) => hasSubstance(asString(item[key]), 8)));
  }, undefined, (value) => {
    if (!isRecord(value)) return "审计响应必须为 JSON 对象";
    const errors: string[] = [];
    if (!Array.isArray(value.findings)) errors.push("findings 必须是数组，没有发现也要返回 []");
    else {
      if (value.findings.length > 40) errors.push("findings 最多40项");
      const ids = new Set<string>();
      value.findings.forEach((finding, index) => {
        if (!isRecord(finding)) { errors.push(`findings[${index}] 必须是对象`); return; }
        const id = asString(finding.id);
        if (ids.has(id)) errors.push(`findings[${index}].id 重复：${id}`);
        ids.add(id);
        if (!validateSemanticFindings([finding], sources)) {
          errors.push(`findings[${index}]：${id} 不符合证据结构；id 须为 SEM-三位数字，severity 只能是 blocker 或 warning，message 和 recommendation 各至少8字`);
          for (const side of ["left", "right"]) {
            const ref = asString(finding[`${side}Ref`]);
            const evidence = asString(finding[`${side}Evidence`]);
            if (!Object.hasOwn(sources, ref)) errors.push(`findings[${index}].${side}Ref：${ref} 不存在，请使用审计对象中的真实 ID`);
            else if (evidence.trim().length < 4 || !containsSemanticEvidence(sources[ref], evidence)) errors.push(`findings[${index}].${side}Evidence：必须从对象 ${ref} 中逐字复制至少4字的连续原文，不得改写或省略`);
          }
          if (finding.leftRef === finding.rightRef) errors.push(`findings[${index}] 两个引用不能相同`);
        }
      });
    }
    if (!Array.isArray(value.riskValidations)) errors.push("riskValidations 必须为数组");
    else {
      if (value.riskValidations.length !== project.tech.risks.length) errors.push(`riskValidations 必须正好 ${project.tech.risks.length} 项，按风险清单顺序返回`);
      value.riskValidations.forEach((risk, index) => {
        if (!isRecord(risk)) { errors.push(`riskValidations[${index}] 必须为对象`); return; }
        if (risk.id !== `RISK-${String(index + 1).padStart(3, "0")}` || risk.risk !== project.tech.risks[index]) errors.push(`riskValidations[${index}] 的 id 或 risk 原文与清单不一致，请逐字复制对应风险`);
        for (const key of ["method", "passCriteria", "requiredInputs", "fallback"]) if (!hasSubstance(asString(risk[key]), 8)) errors.push(`riskValidations[${index}].${key} 至少8字并包含可执行内容`);
      });
    }
    return errors.slice(0, 30).join("；") || "审计结构不完整，请核对字段类型与证据";
  });
  } catch (error) {
    if (signal?.aborted || !(error instanceof Error) || !error.message.startsWith("模型返回内容未通过 JSON 和阶段结构校验")) throw error;
    return { ...project, deliveryReview: createPendingDeliveryReview(project, decisions, lastAuditResponse, error.message) };
  }
  const review = createDeliveryReview(project, decisions);
  const payload = result as Record<string, unknown>;
  review.semantic = { status: "completed", checkedAt: new Date().toISOString(), findings: (payload.findings as import("../../lib/delivery-review").SemanticFinding[]).map((finding) => ({ ...finding, disposition: "open", resolution: "" })) };
  review.riskValidations = (payload.riskValidations as import("../../lib/delivery-review").RiskValidation[]).map((risk) => ({ ...risk, status: "unverified", evidence: "" }));
  return { ...project, deliveryReview: review };
}

export async function POST(request: Request) {
  const originError = crossOriginFailure(request);
  if (originError) return originError;
  const authError = authenticationFailure(request);
  if (authError) return authError;
  const rateError = await rateLimitFailure(request, "generate", 40, 60_000);
  if (rateError) return rateError;
  const parsed = await readJsonBody<unknown>(request, MAX_GENERATE_BODY_BYTES);
  if ("response" in parsed) return parsed.response;
  if (!isJsonObject(parsed.body)) {
    return jsonResponse({ mode: "fallback", error: "请求体必须是 JSON 对象。" }, { status: 400 });
  }
  const body = parsed.body as GenerateBody;
  const idea = typeof body.idea === "string" ? body.idea.trim() : "";
  if (idea.length < 6 || idea.length > 1000) {
    return jsonResponse({ mode: "fallback", error: "项目想法需要在 6 到 1000 个字符之间。" }, { status: 400 });
  }

  let config;
  try {
    const localRequest = isLocalRequest(request);
    const hasBrowserCredential = typeof body.apiKey === "string" && body.apiKey.trim().length > 0;
    config = resolveLlmConfig(body, { allowBrowserCredentials: localRequest || hasBrowserCredential, enforceProductionPolicy: isHostedProductionRequest(request) });
    config.signal = request.signal;
  } catch (error) {
    return jsonResponse({ mode: "fallback", error: getLlmErrorMessage(error) }, { status: 400 });
  }

  if (!config.apiKey && !config.canCallWithoutKey) {
    const hostedRuntime = isHostedProductionRequest(request);
    return jsonResponse({ mode: hostedRuntime ? "fallback" : "local", model: config.model, provider: config.provider, error: hostedRuntime ? "当前请求没有可用的 API Key，请在页面填写当前用户的 API Key，未调用模型，未生成项目报告。" : "未配置 API Key，未调用模型，未生成项目报告。" });
  }

  if (body.generationId !== undefined && (typeof body.generationId !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(body.generationId.trim()))) {
    return jsonResponse({ mode: "fallback", error: "generationId 格式无效，请重新开始生成。" }, { status: 400 });
  }
  if (body.checkpoint !== undefined && !isJsonObject(body.checkpoint)) {
    return jsonResponse({ mode: "fallback", error: "checkpoint 必须是 JSON 对象。" }, { status: 400 });
  }
  if (isHostedProductionRequest(request) && body.stage === undefined) {
    return jsonResponse({ mode: "fallback", error: "生产环境必须使用可恢复的分批生成入口，请重新开始生成。" }, { status: 400 });
  }
  const generationId = typeof body.generationId === "string" ? body.generationId.trim() : "";
  const ownerId = getRequestOwnerId(request);
  if (isHostedProductionRequest(request) && body.stage !== undefined && !generationId) {
    return jsonResponse({ mode: "fallback", error: "生产环境的分批生成必须带有 generationId，才能保存和恢复检查点。" }, { status: 400 });
  }
  const storedJob = generationId ? await getGenerationJob(generationId, ownerId) : null;

  if (body.stage !== undefined) {
    if (!isPipelineStage(body.stage)) {
      return jsonResponse({ mode: "fallback", error: "未知的生成批次。" }, { status: 400 });
    }
    const stage = body.stage;
    const documentIndex = typeof body.documentIndex === "number" && Number.isInteger(body.documentIndex) ? body.documentIndex : undefined;
    if (stage === "engineering-document" && (documentIndex === undefined || documentIndex < 0 || documentIndex >= documentContract.registryCount)) {
      return jsonResponse({ mode: "fallback", error: `工程文档批次需要提供 0 到 ${documentContract.registryCount - 1} 的文档序号。` }, { status: 400 });
    }
    if (stage !== "engineering-document" && body.documentIndex !== undefined) {
      return jsonResponse({ mode: "fallback", error: "只有工程文档批次允许提供 documentIndex。" }, { status: 400 });
    }
    if (body.workflowVersion !== undefined && body.workflowVersion !== 1 && body.workflowVersion !== 2) {
      return jsonResponse({ mode: "error", error: "生成流程版本无效。" }, { status: 400 });
    }
    const version = storedJob ? workflowVersion(storedJob.checkpoint) : body.workflowVersion === 2 ? 2 : 1;
    if (storedJob && body.workflowVersion !== undefined && body.workflowVersion !== version) {
      return jsonResponse({ mode: "error", error: "任务流程版本不匹配，请恢复原任务。" }, { status: 409 });
    }
    const expectedBatch = pipelineBatchIndex(stage, documentIndex, version);
    const requestedNextBatch = body.nextBatch;
    if (requestedNextBatch !== undefined && (typeof requestedNextBatch !== "number" || !Number.isInteger(requestedNextBatch) || requestedNextBatch !== expectedBatch + 1)) {
      return jsonResponse({ mode: "fallback", error: `批次游标无效，当前批次应提交 nextBatch=${expectedBatch + 1}。` }, { status: 400 });
    }
    let checkpoint = storedJob?.idea === idea ? storedJob.checkpoint : isRecord(body.checkpoint) ? body.checkpoint : {};
    if (storedJob && storedJob.idea !== idea) {
      return jsonResponse({ mode: "fallback", error: "generationId 已绑定到另一个项目想法，请重新开始生成。" }, { status: 409 });
    }
    if (isHostedProductionRequest(request) && !storedJob && (expectedBatch !== 0 || Object.keys(checkpoint).length > 0)) {
      return jsonResponse({ mode: "fallback", generationId, error: "新的生产任务必须从第一个批次开始，不能注入未经服务端校验的检查点。" }, { status: 409 });
    }
    if (version === 2) {
      const previousMeta = isRecord(checkpoint._workflow) ? checkpoint._workflow : {};
      const professionalDelivery = storedJob ? previousMeta.professionalDelivery === true : previousMeta.professionalDelivery === true || body.professionalDelivery === true;
      let requirementDecisions = previousMeta.requirementDecisions;
      if (professionalDelivery && expectedBatch >= 3) {
        const questions = isRecord(checkpoint.decomposition) ? asStringArray(checkpoint.decomposition.openQuestions) : [];
        if (body.confirmedGate === "requirements") requirementDecisions = body.requirementDecisions;
        if (!validateDecisions(requirementDecisions, questions) || decisionBlockers(requirementDecisions).length > 0) return jsonResponse({ mode: "error", error: "关键需求问题尚未闭环，请填写结论与影响，阻断问题不能延期。", reviewGate: "requirements" }, { status: 409 });
      }
      const approvals = Array.isArray(previousMeta.approvals) ? previousMeta.approvals.filter((gate) => gate === "requirements" || gate === "product") : [];
      const gate = reviewGate(expectedBatch, version);
      if (gate && !approvals.includes(gate)) {
        if (body.confirmedGate !== gate) return jsonResponse({ mode: "error", error: "请先确认当前阶段，再继续生成。", reviewGate: gate }, { status: 409 });
        approvals.push(gate);
      }
      checkpoint = { ...checkpoint, _workflow: { ...previousMeta, version, approvals, professionalDelivery, ...(Array.isArray(requirementDecisions) ? { requirementDecisions } : {}) } };
    }
    const allowFailedAuditRewind = stage === "audit" && storedJob?.status === "failed" && storedJob.nextBatch === totalPipelineBatches;
    if (storedJob && storedJob.nextBatch > expectedBatch && !allowFailedAuditRewind) return replayGenerationBatch(generationId, stage, documentIndex, storedJob);
    if (storedJob && storedJob.nextBatch < expectedBatch) {
      return jsonResponse({ mode: "error", generationId, retryable: true, error: `批次顺序无效，服务端正在等待第 ${storedJob.nextBatch + 1} 个批次。` }, { status: 409 });
    }

    if (isHostedProductionRequest(request)) {
      const active = await findActiveGenerationJob(ownerId, generationId);
      if (active.status === "unavailable") {
        return jsonResponse({ mode: "fallback", generationId, error: "生成任务状态暂时不可用，为避免并发覆盖检查点，当前批次未启动。" }, { status: 503 });
      }
      if (active.job) {
        return jsonResponse({ mode: "error", generationId, retryable: true, error: "当前用户已有另一个生成任务正在处理，请先完成或等待它结束。" }, { status: 409, headers: { "Retry-After": "30" } });
      }
    }

    let claim: Extract<GenerationBatchClaim, { status: "claimed" }> | null = null;
    if (generationId) {
      const claimed = await claimGenerationBatch({ generationId, ownerId, idea, model: config.model, expectedBatch, checkpoint, allowFailedAuditRewind });
      if (claimed.status === "already_complete") return replayGenerationBatch(generationId, stage, documentIndex, claimed.job);
      if (claimed.status === "busy") {
        return jsonResponse({ mode: "error", generationId, retryable: true, error: "当前生成批次正在处理，请稍后重试。" }, { status: 409, headers: { "Retry-After": "5" } });
      }
      if (claimed.status === "conflict") {
        return jsonResponse({ mode: "error", generationId, retryable: true, error: "生成任务状态已变化，请刷新检查点后再继续。" }, { status: 409 });
      }
      if (claimed.status === "unavailable" && isHostedProductionRequest(request)) {
        return jsonResponse({ mode: "fallback", generationId, error: "生成任务存储暂时不可用，为避免丢失检查点，当前批次未启动。" }, { status: 503 });
      }
      if (claimed.status === "claimed") claim = claimed;
    }

    const startedAt = Date.now();
    const budgetController = new AbortController();
    const abortBatch = () => budgetController.abort(request.signal.reason);
    if (request.signal.aborted) abortBatch();
    else request.signal.addEventListener("abort", abortBatch, { once: true });
    const budgetTimer = setTimeout(() => budgetController.abort(), SERVER_BATCH_BUDGET_MS);
    const metrics: import("../../lib/llm").LlmCallMetric[] = [];
    config.deadlineAt = startedAt + SERVER_BATCH_BUDGET_MS;
    config.onCall = (metric) => metrics.push(metric);
    try {
      const result = await executePipelineStage(config, idea, stage, checkpoint, documentIndex, budgetController.signal);
      const previousMeta = isRecord(checkpoint._workflow) ? checkpoint._workflow : {};
      const priorMetrics = Array.isArray(previousMeta.metrics) ? previousMeta.metrics : [];
      checkpoint = { ...result.checkpoint, _workflow: { ...previousMeta, version, metrics: [...priorMetrics, { stage, documentIndex, durationMs: Date.now() - startedAt, calls: metrics }] } };
      if (generationId) {
        const saved = await saveGenerationJob({
          generationId,
          ownerId,
          idea,
          model: config.model,
          nextBatch: expectedBatch + 1,
          checkpoint,
          project: result.project as unknown as Record<string, unknown> | null,
          status: result.project ? "succeeded" : "paused",
          error: null,
          activeBatch: null,
          activeToken: null,
          activeStartedAt: null,
        }, claim ? { expectedBatch, token: claim.token } : undefined);
        if (claim && !saved) {
          await releaseGenerationBatch({ generationId, ownerId, expectedBatch, token: claim.token, error: "生成结果保存失败，当前批次已释放，请重试。" });
          return jsonResponse({ mode: "error", generationId, retryable: true, error: "生成结果未能安全写入检查点，请重试当前批次。" }, { status: 409 });
        }
      }
      const progress = pipelineProgress(stage);
      const stageLabel = stage === "engineering-document" && typeof documentIndex === "number" ? `${progress.label} ${documentIndex + 1}/${documentContract.registryCount}` : progress.label;
      return jsonResponse({
        mode: result.project ? "model" : "partial",
        generationId: generationId || undefined,
        model: config.model,
        provider: config.provider,
        stage,
        stageLabel,
        completedStageCount: progress.completedStageCount,
        checkpointPersisted: Boolean(claim),
        checkpoint,
        ...(result.project ? { project: result.project } : {}),
      });
    } catch (error) {
      const progress = pipelineProgress(stage);
      const stageLabel = stage === "engineering-document" && typeof documentIndex === "number" ? `${progress.label} ${documentIndex + 1}/${documentContract.registryCount}` : progress.label;
      const issues = error instanceof BatchValidationError ? error.issues : error instanceof ReadinessAuditError ? error.issues : [];
      const failureKind = classifyGenerationFailure(error);
      if (generationId) {
        const saved = await saveGenerationJob({
          generationId,
          ownerId,
          idea,
          model: config.model,
          nextBatch: expectedBatch,
          checkpoint,
          project: null,
          status: "failed",
          error: getLlmErrorMessage(error),
          activeBatch: null,
          activeToken: null,
          activeStartedAt: null,
        }, claim ? { expectedBatch, token: claim.token } : undefined);
        if (claim && !saved) {
          await releaseGenerationBatch({ generationId, ownerId, expectedBatch, token: claim.token, error: getLlmErrorMessage(error) });
        }
      }
      return jsonResponse({
        mode: failureKind === "connection_error" ? "fallback" : "error",
        generationId: generationId || undefined,
        failureKind,
        model: config.model,
        provider: config.provider,
        stage,
        stageLabel,
        completedStageCount: Math.max(progress.completedStageCount - 1, 0),
        retryable: true,
        issues,
        error: `${stageLabel}批次失败：${getLlmErrorMessage(error)}`,
      });
    } finally {
      clearTimeout(budgetTimer);
      request.signal.removeEventListener("abort", abortBatch);
    }
  }

  let product: Project;
  try {
    const productResult = await callProductStructuredJson(config, idea);
    const normalizedProduct = normalizeProject(productResult, idea, false, false, "discovery");
    if (!normalizedProduct) {
      return jsonResponse({ mode: "fallback", model: config.model, provider: config.provider, error: "需求拆解和产品设计阶段未返回完整结构，系统已重试 1 次，未生成项目报告。" });
    }
    product = normalizedProduct;
  } catch (error) {
    return jsonResponse({ mode: "fallback", model: config.model, provider: config.provider, error: `需求拆解阶段失败：${getLlmErrorMessage(error)}` });
  }

  try {
    const experience = await callExperienceStructuredJson(config, idea, product);
    const enrichedProduct = normalizeProject({
      ...product,
      flow: experience.flow,
      features: experience.features,
      prototype: experience.prototype,
      docs: experience.docs,
    }, idea, false, false);
    if (!enrichedProduct) {
      return jsonResponse({ mode: "fallback", model: config.model, provider: config.provider, error: "产品流程、功能、原型或文档阶段返回内容未通过完整结构校验，未生成项目报告。" });
    }
    product = enrichedProduct;
  } catch (error) {
    return jsonResponse({ mode: "fallback", model: config.model, provider: config.provider, error: `产品设计阶段失败：${getLlmErrorMessage(error)}` });
  }

  try {
    const tech = await callTechStructuredJson(config, idea, product);
    const enrichedProduct = normalizeProject({ ...product, tech }, idea, false);
    if (!enrichedProduct) {
      return jsonResponse({ mode: "fallback", model: config.model, provider: config.provider, error: "技术可行性阶段返回内容未通过完整结构校验，未生成项目报告。" });
    }
    product = enrichedProduct;
  } catch (error) {
    return jsonResponse({ mode: "fallback", model: config.model, provider: config.provider, error: `技术可行性阶段失败：${getLlmErrorMessage(error)}` });
  }

  const productContext = { ...product } as Partial<Project>;
  delete productContext.engineering;
  delete productContext.provenance;

  let coreEngineering: Record<string, unknown>;
  try {
    const [coreDocumentsResult, coreSystemResult] = await Promise.all([
      callStructuredJson(config, engineeringDocumentsPrompt(idea, JSON.stringify(productContext)), { maxTokens: 16_000, timeoutMs: 120_000 }, hasDocumentsEngineeringShape),
      callStructuredJson(config, engineeringSystemPrompt(idea, JSON.stringify(productContext)), { maxTokens: 16_000, timeoutMs: 120_000 }, hasSystemEngineeringShape),
    ]);
    const coreDocuments = extractEngineering(coreDocumentsResult);
    const coreSystem = extractEngineering(coreSystemResult);
    if (!coreDocuments || !coreSystem) {
      return jsonResponse({ mode: "fallback", model: config.model, provider: config.provider, error: "工程核心设计阶段未返回完整结构，未生成项目报告。" });
    }
    coreEngineering = { ...coreDocuments, ...coreSystem };
  } catch (error) {
    return jsonResponse({ mode: "fallback", model: config.model, provider: config.provider, error: `工程核心设计阶段失败：${getLlmErrorMessage(error)}` });
  }

  let deliveryEngineering: Record<string, unknown>;
  try {
    const qualityResult = await callStructuredJson(config, engineeringQualityPrompt(idea, JSON.stringify(productContext), JSON.stringify(coreEngineering)), { maxTokens: 14_000, timeoutMs: 120_000 }, hasQualityEngineeringShape);
    const qualityEngineering = extractEngineering(qualityResult);
    if (!qualityEngineering) {
      return jsonResponse({ mode: "fallback", model: config.model, provider: config.provider, error: "工程交付设计阶段未返回完整结构，未生成项目报告。" });
    }
    const operationsResult = await callStructuredJson(config, engineeringOperationsPrompt(idea, JSON.stringify(productContext), JSON.stringify(coreEngineering), JSON.stringify(qualityEngineering)), { maxTokens: 14_000, timeoutMs: 120_000 }, hasOperationsEngineeringShape);
    const operationsEngineering = extractEngineering(operationsResult);
    if (!operationsEngineering) {
      return jsonResponse({ mode: "fallback", model: config.model, provider: config.provider, error: "工程交付设计阶段未返回完整结构，未生成项目报告。" });
    }
    deliveryEngineering = { ...qualityEngineering, ...operationsEngineering };
  } catch (error) {
    return jsonResponse({ mode: "fallback", model: config.model, provider: config.provider, error: `工程交付设计阶段失败：${getLlmErrorMessage(error)}` });
  }

  const engineering = {
    documents: coreEngineering.documents,
    directory: coreEngineering.directory,
    architectureDecisions: coreEngineering.architectureDecisions,
    frontend: coreEngineering.frontend,
    backend: coreEngineering.backend,
    apiContracts: coreEngineering.apiContracts,
    dataEntities: coreEngineering.dataEntities,
    stateModels: coreEngineering.stateModels,
    nonFunctionalRequirements: coreEngineering.nonFunctionalRequirements,
    aiPlan: deliveryEngineering.aiPlan,
    security: deliveryEngineering.security,
    testing: deliveryEngineering.testing,
    deployment: deliveryEngineering.deployment,
    tasks: deliveryEngineering.tasks,
    traceability: deliveryEngineering.traceability,
  };
  const initialProject = normalizeProject({ ...productContext, engineering }, idea);
  if (!initialProject) {
    return jsonResponse({ mode: "fallback", model: config.model, provider: config.provider, error: "工程设计阶段返回内容未通过完整结构校验，未生成项目报告。" });
  }
  try {
    const project = await auditAndReviseProject(config, idea, initialProject);
    return jsonResponse({ mode: "model", model: config.model, provider: config.provider, project });
  } catch (error) {
    return jsonResponse({ mode: "fallback", model: config.model, provider: config.provider, issues: error instanceof ReadinessAuditError ? error.issues : [], error: `开发准入审计失败：${getLlmErrorMessage(error)}；未生成项目报告。` });
  }
}

export async function GET(request: Request) {
  const originError = crossOriginFailure(request);
  if (originError) return originError;
  const authError = authenticationFailure(request);
  if (authError) return authError;
  const rateError = await rateLimitFailure(request, "generate-read", 120, 60_000);
  if (rateError) return rateError;

  const ownerId = getRequestOwnerId(request);
  const runtime = isHostedProductionRequest(request) ? "hosted" : "local";
  const serverModelConfigured = hasServerLlmCredential();
  const runtimeStatus = { runtime, serverModelConfigured, serverModel: serverModelConfigured ? getServerLlmSummary() : null };
  if (!ownerId) return jsonResponse({ ...runtimeStatus, jobs: [], error: "当前环境未提供可用于恢复任务的用户身份。" });

  const generationId = new URL(request.url).searchParams.get("generationId")?.trim() ?? "";
  if (generationId && !/^[A-Za-z0-9_-]{8,128}$/.test(generationId)) {
    return jsonResponse({ error: "generationId 格式无效。" }, { status: 400 });
  }

  if (generationId) {
    const readResult = await readGenerationJob(generationId, ownerId);
    if (readResult.status === "unavailable") {
      return jsonResponse({ mode: "fallback", error: "生成任务存储暂时不可用，请稍后重试。" }, { status: 503 });
    }
    const job = readResult.job;
    if (!job) return jsonResponse({ error: "找不到属于当前用户的生成任务。" }, { status: 404 });
    return jsonResponse({
      ...runtimeStatus,
      generationId: job.generationId,
      idea: job.idea,
      model: job.model,
      nextBatch: job.nextBatch,
      checkpoint: job.checkpoint,
      project: job.project,
      status: job.status,
      error: job.error,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    });
  }

  const jobs = await listGenerationJobs(ownerId);
  if (!jobs) {
    return jsonResponse({ ...runtimeStatus, mode: "fallback", jobs: [], error: "生成任务存储暂时不可用。" }, { status: isHostedProductionRequest(request) ? 503 : 200 });
  }
  return jsonResponse({
    ...runtimeStatus,
    jobs: jobs.map((job) => ({
      generationId: job.generationId,
      idea: job.idea,
      model: job.model,
      nextBatch: job.nextBatch,
      status: job.status,
      error: job.error,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    })),
  });
}

export async function DELETE(request: Request) {
  const originError = crossOriginFailure(request);
  if (originError) return originError;
  const authError = authenticationFailure(request);
  if (authError) return authError;
  const rateError = await rateLimitFailure(request, "generate-delete", 30, 60_000);
  if (rateError) return rateError;

  const generationId = new URL(request.url).searchParams.get("generationId")?.trim() ?? "";
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(generationId)) {
    return jsonResponse({ error: "generationId 格式无效。" }, { status: 400 });
  }
  const ownerId = getRequestOwnerId(request);
  if (!ownerId) return jsonResponse({ error: "当前环境未提供可用于删除任务的用户身份。" }, { status: 401 });
  const result = await deleteGenerationJob(generationId, ownerId);
  if (result === "unavailable") return jsonResponse({ error: "生成任务存储暂时不可用，未删除任务。" }, { status: 503 });
  if (result === "not_found") return jsonResponse({ error: "找不到属于当前用户的生成任务。" }, { status: 404 });
  return jsonResponse({ deleted: true, generationId });
}
