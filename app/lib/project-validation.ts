import { isDeliveryReview } from "./delivery-review";
import { auditProject } from "./readiness";
import type { DevelopmentReadiness, Project } from "./project-types";

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

function hasStrings(value: UnknownRecord, fields: readonly string[]) {
  return fields.every((field) => isString(value[field]));
}

function hasStringArrays(value: UnknownRecord, fields: readonly string[]) {
  return fields.every((field) => isStringArray(value[field]));
}

function isPriority(value: unknown): value is "P0" | "P1" | "P2" {
  return value === "P0" || value === "P1" || value === "P2";
}

function isRequirementActor(value: unknown) {
  return isRecord(value) && hasStrings(value, ["id", "name", "role", "needs", "evidence"]);
}

function isRequirementScenario(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["id", "title", "actorId", "actor", "trigger", "precondition", "success"])
    && hasStringArrays(value, ["steps", "exceptions"]);
}

function isRequirementAcceptance(value: unknown) {
  return isRecord(value) && hasStrings(value, ["id", "criterion", "verification"]);
}

function isUser(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["actorId", "name", "role", "description", "evidence"])
    && hasStringArrays(value, ["tags", "jobs", "painPoints", "successSignals"])
    && (value.primary === undefined || typeof value.primary === "boolean");
}

function isFlowStep(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["title", "description", "actorId", "actor", "scenarioId", "screenId"])
    && hasStringArrays(value, ["preconditions", "inputs", "systemActions", "outputs", "exceptions"]);
}

function isFeature(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["id", "title", "description", "value", "userStory"])
    && isPriority(value.priority)
    && hasStringArrays(value, ["requirementIds", "scenarioIds", "preconditions", "acceptanceCriteria", "businessRules", "edgeCases", "dependencies"]);
}

function isPrototypeScreen(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["id", "label", "title", "description", "cta", "route"])
    && hasStringArrays(value, ["featureIds", "layout", "components", "states", "interactions", "dataBindings", "accessibility"]);
}

function isArchitectureItem(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["title", "description"])
    && (value.primary === undefined || typeof value.primary === "boolean");
}

function isProjectDocument(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["title", "description", "type"])
    && (value.highlight === undefined || typeof value.highlight === "boolean");
}

function isEngineeringDocument(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["id", "title", "type", "version", "audience", "purpose", "status"])
    && (value.status === "draft" || value.status === "to_confirm")
    && hasStringArrays(value, ["inputs", "outputs", "acceptance"])
    && Array.isArray(value.sections)
    && value.sections.every((section) => isRecord(section)
      && hasStrings(section, ["heading", "content"])
      && hasStringArrays(section, ["checklist", "references"]));
}

function isArchitectureDecision(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["id", "title", "context", "decision", "status"])
    && (value.status === "proposed" || value.status === "accepted" || value.status === "to_confirm")
    && hasStringArrays(value, ["alternatives", "consequences"]);
}

function isEngineeringModule(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["id", "name", "responsibility", "failureHandling", "testStrategy"])
    && hasStringArrays(value, ["interfaces", "dependencies", "dataFlow"]);
}

function isApiField(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["name", "type", "description", "example"])
    && typeof value.required === "boolean";
}

function isApiError(value: unknown) {
  return isRecord(value) && hasStrings(value, ["code", "when", "response"]);
}

function isApiContract(value: unknown) {
  if (!isRecord(value) || !hasStrings(value, ["id", "method", "path", "purpose", "auth", "idempotency", "timeout", "retryPolicy", "rateLimit", "requestExample", "responseExample", "sideEffects"])) return false;
  const request = value.request;
  const response = value.response;
  return isRecord(request)
    && hasStrings(request, ["contentType"])
    && Array.isArray(request.fields)
    && request.fields.every(isApiField)
    && isRecord(response)
    && hasStrings(response, ["successStatus", "contentType"])
    && Array.isArray(response.fields)
    && response.fields.every(isApiField)
    && Array.isArray(value.errors)
    && value.errors.every(isApiError);
}

function isDataField(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["name", "type", "description", "source"])
    && typeof value.required === "boolean";
}

function isDataEntity(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["name", "purpose", "primaryKey", "retention"])
    && Array.isArray(value.fields)
    && value.fields.every(isDataField)
    && hasStringArrays(value, ["indexes", "relationships", "constraints", "lifecycle"]);
}

function isStateTransition(value: unknown) {
  return isRecord(value) && hasStrings(value, ["from", "event", "to", "guard", "sideEffect"]);
}

function isStateModel(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["id", "name", "initialState"])
    && hasStringArrays(value, ["states", "terminalStates"])
    && Array.isArray(value.transitions)
    && value.transitions.every(isStateTransition);
}

function isNfr(value: unknown) {
  return isRecord(value) && hasStrings(value, ["id", "category", "requirement", "target", "verification"]);
}

function isSecurityControl(value: unknown) {
  return isRecord(value) && hasStrings(value, ["id", "area", "control", "verification"]);
}

function isTestCase(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["id", "title", "type", "expected", "expectedEvidence", "cleanup", "automation"])
    && isPriority(value.priority)
    && hasStringArrays(value, ["preconditions", "steps", "testData"]);
}

function isDeploymentEnvironment(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["name", "purpose", "dataPolicy"])
    && hasStringArrays(value, ["config", "dependencies"]);
}

function isTask(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["id", "title", "type", "assigneeRole", "estimate", "description", "deliverable"])
    && isPriority(value.priority)
    && hasStringArrays(value, ["dependsOn", "acceptance", "definitionOfDone"]);
}

function isTraceabilityRow(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["requirementId", "featureId", "screenId", "apiId", "entityName", "taskId", "note", "status"])
    && (value.status === "covered" || value.status === "to_confirm")
    && isStringArray(value.testIds);
}

function isReadinessCheck(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["id", "label", "detail", "evidence", "remediation"])
    && (value.status === "pass" || value.status === "warning" || value.status === "fail");
}

function isReadinessStage(value: unknown) {
  return isRecord(value)
    && hasStrings(value, ["id", "label"])
    && typeof value.score === "number"
    && Number.isFinite(value.score)
    && (value.status === "pass" || value.status === "warning" || value.status === "fail")
    && Array.isArray(value.checks)
    && value.checks.every(isReadinessCheck);
}

function isReadiness(value: unknown): value is DevelopmentReadiness {
  return isRecord(value)
    && typeof value.score === "number"
    && Number.isFinite(value.score)
    && typeof value.threshold === "number"
    && Number.isFinite(value.threshold)
    && hasStrings(value, ["summary", "auditedAt"])
    && typeof value.revisionCount === "number"
    && Number.isInteger(value.revisionCount)
    && value.revisionCount >= 0
    && value.revisionCount <= 2
    && (value.status === "ready" || value.status === "needs_revision" || value.status === "blocked")
    && Array.isArray(value.stages)
    && value.stages.every(isReadinessStage)
    && Array.isArray(value.issues)
    && value.issues.every(isReadinessCheck);
}

function comparableReadiness(value: DevelopmentReadiness) {
  return JSON.stringify({
    score: value.score,
    threshold: value.threshold,
    status: value.status,
    summary: value.summary,
    stages: value.stages,
    issues: value.issues,
  });
}

function isEngineering(value: unknown) {
  if (!isRecord(value)) return false;
  const testing = value.testing;
  const deployment = value.deployment;
  return Array.isArray(value.documents)
    && value.documents.every(isEngineeringDocument)
    && isStringArray(value.directory)
    && Array.isArray(value.architectureDecisions)
    && value.architectureDecisions.every(isArchitectureDecision)
    && Array.isArray(value.frontend)
    && value.frontend.every(isEngineeringModule)
    && Array.isArray(value.backend)
    && value.backend.every(isEngineeringModule)
    && Array.isArray(value.apiContracts)
    && value.apiContracts.every(isApiContract)
    && Array.isArray(value.dataEntities)
    && value.dataEntities.every(isDataEntity)
    && Array.isArray(value.stateModels)
    && value.stateModels.every(isStateModel)
    && Array.isArray(value.nonFunctionalRequirements)
    && value.nonFunctionalRequirements.every(isNfr)
    && isStringArray(value.aiPlan)
    && Array.isArray(value.security)
    && value.security.every(isSecurityControl)
    && isRecord(testing)
    && hasStrings(testing, ["strategy"])
    && hasStringArrays(testing, ["levels", "entryCriteria", "exitCriteria", "evaluation"])
    && Array.isArray(testing.cases)
    && testing.cases.every(isTestCase)
    && isRecord(deployment)
    && Array.isArray(deployment.environments)
    && deployment.environments.every(isDeploymentEnvironment)
    && hasStringArrays(deployment, ["configuration", "pipeline", "observability", "rollback", "backupAndRecovery", "incidentResponse"])
    && Array.isArray(value.tasks)
    && value.tasks.every(isTask)
    && Array.isArray(value.traceability)
    && value.traceability.every(isTraceabilityRow);
}

export function isRestorableProject(value: unknown, requireReadiness = true): value is Project {
  if (!isRecord(value) || !hasStrings(value, ["title", "idea", "oneLiner"])) return false;
  if (value.deliveryReview !== undefined && !isDeliveryReview(value.deliveryReview)) return false;
  if (value.provenance !== undefined && (!isRecord(value.provenance) || value.provenance.origin !== "model" || !hasStrings(value.provenance, ["label", "generatedAt"]))) return false;

  const decomposition = value.decomposition;
  const brief = value.brief;
  const tech = value.tech;
  if (!isRecord(decomposition) || !hasStrings(decomposition, ["goal"]) || !hasStringArrays(decomposition, ["facts", "inputs", "outputs", "assumptions", "constraints", "openQuestions", "outOfScope"]) || !Array.isArray(decomposition.actors) || !decomposition.actors.every(isRequirementActor) || !Array.isArray(decomposition.scenarios) || !decomposition.scenarios.every(isRequirementScenario) || !Array.isArray(decomposition.acceptanceCriteria) || !decomposition.acceptanceCriteria.every(isRequirementAcceptance)) return false;
  if (!isRecord(brief) || !hasStrings(brief, ["problem", "solution", "goal", "constraints"])) return false;
  if (!isRecord(tech) || !hasStrings(tech, ["conclusion", "summary"]) || typeof tech.score !== "number" || !Number.isFinite(tech.score) || !hasStringArrays(tech, ["stack", "risks", "assumptions", "verificationPlan", "operationalNotes"]) || !Array.isArray(tech.architecture) || !tech.architecture.every(isArchitectureItem)) return false;
  if (!Array.isArray(value.users) || !value.users.every(isUser) || !Array.isArray(value.flow) || !value.flow.every(isFlowStep) || !Array.isArray(value.features) || !value.features.every(isFeature) || !Array.isArray(value.prototype) || !value.prototype.every(isPrototypeScreen) || !Array.isArray(value.docs) || !value.docs.every(isProjectDocument) || !isEngineering(value.engineering)) return false;

  const readiness = value.readiness;
  if (readiness !== undefined && !isReadiness(readiness)) return false;
  if (requireReadiness && !isReadiness(readiness)) return false;
  const validatedReadiness = isReadiness(readiness) ? readiness : null;

  try {
    if (validatedReadiness === null) return true;
    const audited = auditProject(value as Project, validatedReadiness.revisionCount);
    return comparableReadiness(audited) === comparableReadiness(validatedReadiness);
  } catch {
    return false;
  }
}
