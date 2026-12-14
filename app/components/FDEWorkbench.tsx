"use client";

import { DeliveryReviewPanel } from "./DeliveryReviewPanel";
import { initialDecisions, validateDecisions, deferUnansweredQuestions, projectDeliveryBlockers, type RequirementDecision, type DeliveryReview } from "../lib/delivery-review";
import { createEngineeringArtifacts } from "../lib/engineering-artifacts";

import { BATCH_TIMEOUT_MS, pipelineFor, workflowVersion, reviewGate, pendingReviewGate, type ReviewGate, type GenerationDepth } from "../lib/generation-workflow";
import { saveHistory, readHistory, deleteHistory, type HistoryEntry } from "../lib/project-history";
import { useEffect, useMemo, useRef, useState } from "react";
import { createMarkdownDocuments, createMarkdownZip } from "../lib/markdown-export";
import { probeModelConnection, type ModelConnectionResult } from "../lib/model-connection";
import type { Project } from "../lib/project-types";
import { isRestorableProject } from "../lib/project-validation";
import { auditProject } from "../lib/readiness";

type StageId = "decompose" | "brief" | "users" | "flow" | "mvp" | "prototype" | "tech" | "docs";
type Stage = { id: StageId; label: string; hint: string };
type ProjectStatus = "idle" | "generating" | "ready" | "draft" | "error" | "paused" | "review";
type ModelCallMode = "idle" | "testing" | "model" | "local" | "fallback";
type GenerationMode = "model" | "blocked" | "error";
type GenerationResponseMode = GenerationMode | "local" | "fallback" | "partial";
type GenerationFailureKind = "connection_error" | "parse_error" | "schema_error" | "quality_error" | "generation_error";

const stages: Stage[] = [
  { id: "decompose", label: "需求拆解", hint: "Discover" },
  { id: "brief", label: "项目说明", hint: "What & Why" },
  { id: "users", label: "目标用户", hint: "Who" },
  { id: "flow", label: "核心流程", hint: "How" },
  { id: "mvp", label: "MVP 功能", hint: "Scope" },
  { id: "prototype", label: "可点击原型", hint: "Prototype" },
  { id: "tech", label: "技术可行性", hint: "Feasibility" },
  { id: "docs", label: "工程文档", hint: "Delivery" },
];

const generationPhases = [
  { label: "需求拆解", message: "区分事实、目标、角色、场景、假设和待确认问题" },
  { label: "项目说明", message: "提取问题、目标、价值和边界" },
  { label: "目标用户", message: "识别主要用户和真实使用场景" },
  { label: "核心流程", message: "整理从输入到完成目标的关键路径" },
  { label: "MVP 功能", message: "按用户价值和优先级收敛功能范围" },
  { label: "可点击原型", message: "把核心路径映射成可交互页面" },
  { label: "技术可行性", message: "拆解架构、技术栈、风险和假设" },
  { label: "工程文档", message: "生成研发、测试和验收交付清单" },
];

const generationCheckpointStorageKey = "fde-assistant-generation-checkpoint-v4";
const legacyGenerationCheckpointStorageKey = "fde-assistant-generation-checkpoint-v3";
const savedProjectStorageKey = "fde-assistant-project-v1";
const savedDraftStorageKey = "fde-assistant-project-draft-v1";
const savedProjectMaxAgeMs = 30 * 24 * 60 * 60 * 1000;
const savedProjectMaxBytes = 4 * 1024 * 1024;
const savedModelConfigMaxBytes = 64 * 1024;
const modelApiKeyMaxLength = 4_096;

type ValidationIssue = { path: string; code: string; message: string };
type ReadinessIssue = { id: string; label: string; detail: string; evidence: string; remediation: string };
type GenerationIssue = ValidationIssue | ReadinessIssue;
type SavedGeneration = { depth?: GenerationDepth; idea: string; model: string; nextBatch: number; checkpoint: Record<string, unknown>; generationId?: string };
type SavedProject = { version: 1; idea: string; project: Project; confirmedStages: StageId[]; savedAt: string; generationId?: string; draft?: boolean };
type SavedDraft = { version: 1; idea: string; project: Project; confirmedStages: StageId[]; savedAt: string; generationId?: string };
type ServerGenerationSummary = { generationId: string; idea: string; model: string; nextBatch: number; status: "running" | "paused" | "failed" | "succeeded"; error?: string; updatedAt?: string };

function readStorageValue(storage: Storage, key: string) {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function removeStorageValue(storage: Storage, key: string) {
  try {
    storage.removeItem(key);
    return true;
  } catch {
    // Storage can be unavailable in a restricted browser context.
    return false;
  }
}

async function waitForGenerationRetry(delayMs: number, signal: AbortSignal) {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      resolve();
    }, delayMs);
    const abort = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(new DOMException("生成请求已取消", "AbortError"));
    };
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

function getBrowserStorage(kind: "localStorage" | "sessionStorage") {
  try {
    return window[kind];
  } catch {
    return null;
  }
}

function isStoredJsonWithinLimit(raw: string) {
  try {
    return raw.length <= savedProjectMaxBytes && new TextEncoder().encode(raw).byteLength <= savedProjectMaxBytes;
  } catch {
    return false;
  }
}

function isValidGenerationId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(value);
}

function normalizeConfirmedStages(value: unknown) {
  const selected = new Set(Array.isArray(value) ? value : []);
  return stages.filter((stage) => selected.has(stage.id)).map((stage) => stage.id);
}

function isStoredTimestampRecent(timestamp: number) {
  const age = Date.now() - timestamp;
  return Number.isFinite(age) && age >= 0 && age <= savedProjectMaxAgeMs;
}

function modelConfigTimestamp() {
  return Date.now();
}

function readSavedGeneration() {
  const sources: Array<[Storage, string]> = [];
  const localStorage = getBrowserStorage("localStorage");
  const sessionStorage = getBrowserStorage("sessionStorage");
  if (localStorage) sources.push([localStorage, generationCheckpointStorageKey]);
  if (sessionStorage) sources.push([sessionStorage, generationCheckpointStorageKey]);
  if (localStorage) sources.push([localStorage, legacyGenerationCheckpointStorageKey]);
  if (sessionStorage) sources.push([sessionStorage, legacyGenerationCheckpointStorageKey]);
  for (const [storage, key] of sources) {
    const raw = readStorageValue(storage, key);
    if (!raw) continue;
    if (!isStoredJsonWithinLimit(raw)) {
      if (storage) removeStorageValue(storage, key);
      continue;
    }
    try {
      const saved = JSON.parse(raw) as SavedGeneration;
      if (saved && typeof saved.idea === "string" && saved.idea.trim() && typeof saved.model === "string" && saved.model.trim() && Number.isInteger(saved.nextBatch) && saved.nextBatch > 0 && saved.nextBatch <= 24 && isRecord(saved.checkpoint) && (saved.generationId === undefined || isValidGenerationId(saved.generationId))) return saved;
      removeStorageValue(storage, key);
    } catch {
      // Try the next storage location without replacing a valid checkpoint.
      if (storage) removeStorageValue(storage, key);
    }
  }
  return null;
}

function saveGenerationCheckpoint(saved: SavedGeneration) {
  const serialized = JSON.stringify(saved);
  if (!isStoredJsonWithinLimit(serialized)) return false;
  let savedSuccessfully = false;
  for (const storage of [getBrowserStorage("localStorage"), getBrowserStorage("sessionStorage")]) {
    if (!storage) continue;
    try {
      storage.setItem(generationCheckpointStorageKey, serialized);
      savedSuccessfully = true;
    } catch {
      // Keep trying the other storage; React state still keeps the active request alive.
    }
  }
  return savedSuccessfully;
}

function clearGenerationCheckpoint() {
  let cleared = true;
  let hasStorage = false;
  for (const storage of [getBrowserStorage("localStorage"), getBrowserStorage("sessionStorage")]) {
    if (!storage) continue;
    hasStorage = true;
    cleared = removeStorageValue(storage, generationCheckpointStorageKey) && cleared;
    cleared = removeStorageValue(storage, legacyGenerationCheckpointStorageKey) && cleared;
  }
  return !hasStorage || cleared;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readSavedProject() {
  for (const storage of [getBrowserStorage("localStorage"), getBrowserStorage("sessionStorage")]) {
    const raw = storage ? readStorageValue(storage, savedProjectStorageKey) : null;
    if (!raw) continue;
    if (!isStoredJsonWithinLimit(raw)) {
      if (storage) removeStorageValue(storage, savedProjectStorageKey);
      continue;
    }
    try {
      const saved = JSON.parse(raw) as Partial<SavedProject>;
      const savedAt = typeof saved.savedAt === "string" ? Date.parse(saved.savedAt) : Number.NaN;
      const projectIdeaMatches = isRecord(saved.project) && typeof saved.project.idea === "string" && typeof saved.idea === "string" && saved.project.idea.trim() === saved.idea.trim();
      if (saved.version !== 1 || typeof saved.idea !== "string" || !saved.idea.trim() || !projectIdeaMatches || !isRestorableProject(saved.project) || !isStoredTimestampRecent(savedAt)) {
        if (storage) removeStorageValue(storage, savedProjectStorageKey);
        continue;
      }
      const confirmedStages = normalizeConfirmedStages(saved.confirmedStages);
      return { version: 1 as const, idea: saved.idea, project: saved.project, confirmedStages, savedAt: new Date(savedAt).toISOString(), generationId: isValidGenerationId(saved.generationId) ? saved.generationId : undefined, draft: saved.draft === true };
    } catch {
      // Try the session fallback before deciding that no project can be restored.
      if (storage) removeStorageValue(storage, savedProjectStorageKey);
    }
  }
  return null;
}

function saveProjectSnapshot(idea: string, project: Project, confirmedStages: readonly StageId[], generationId?: string, draft = false) {
  const saved: SavedProject = { version: 1, idea, project, confirmedStages: normalizeConfirmedStages(confirmedStages), savedAt: new Date().toISOString(), generationId: isValidGenerationId(generationId) ? generationId : undefined, draft };
  const serialized = JSON.stringify(saved);
  if (new TextEncoder().encode(serialized).byteLength > savedProjectMaxBytes) return false;
  let savedSuccessfully = false;
  for (const storage of [getBrowserStorage("localStorage"), getBrowserStorage("sessionStorage")]) {
    if (!storage) continue;
    try {
      storage.setItem(savedProjectStorageKey, serialized);
      savedSuccessfully = true;
      break;
    } catch {
      // Fall back to session storage when the persistent browser quota is full.
    }
  }
  return savedSuccessfully;
}

function clearSavedProject() {
  let cleared = true;
  let hasStorage = false;
  for (const storage of [getBrowserStorage("localStorage"), getBrowserStorage("sessionStorage")]) {
    if (!storage) continue;
    hasStorage = true;
    cleared = removeStorageValue(storage, savedProjectStorageKey) && cleared;
  }
  return !hasStorage || cleared;
}

function readSavedDraft() {
  for (const storage of [getBrowserStorage("localStorage"), getBrowserStorage("sessionStorage")]) {
    const raw = storage ? readStorageValue(storage, savedDraftStorageKey) : null;
    if (!raw) continue;
    if (!isStoredJsonWithinLimit(raw)) {
      if (storage) removeStorageValue(storage, savedDraftStorageKey);
      continue;
    }
    try {
      const saved = JSON.parse(raw) as Partial<SavedDraft>;
      const savedAt = typeof saved.savedAt === "string" ? Date.parse(saved.savedAt) : Number.NaN;
      const projectIdeaMatches = isRecord(saved.project) && typeof saved.project.idea === "string" && typeof saved.idea === "string" && saved.project.idea.trim() === saved.idea.trim();
      if (saved.version !== 1 || typeof saved.idea !== "string" || !saved.idea.trim() || !projectIdeaMatches || !isRestorableProject(saved.project, false) || !isStoredTimestampRecent(savedAt)) {
        if (storage) removeStorageValue(storage, savedDraftStorageKey);
        continue;
      }
      const confirmedStages = normalizeConfirmedStages(saved.confirmedStages);
      return { version: 1 as const, idea: saved.idea, project: saved.project, confirmedStages, savedAt: new Date(savedAt).toISOString(), generationId: isValidGenerationId(saved.generationId) ? saved.generationId : undefined };
    } catch {
      // Try the session fallback before deciding that no draft can be restored.
      if (storage) removeStorageValue(storage, savedDraftStorageKey);
    }
  }
  return null;
}

function saveDraftSnapshot(idea: string, project: Project, confirmedStages: readonly StageId[], generationId?: string) {
  const saved: SavedDraft = { version: 1, idea, project, confirmedStages: normalizeConfirmedStages(confirmedStages), savedAt: new Date().toISOString(), generationId: isValidGenerationId(generationId) ? generationId : undefined };
  const serialized = JSON.stringify(saved);
  if (new TextEncoder().encode(serialized).byteLength > savedProjectMaxBytes) return false;
  let savedSuccessfully = false;
  for (const storage of [getBrowserStorage("localStorage"), getBrowserStorage("sessionStorage")]) {
    if (!storage) continue;
    try {
      storage.setItem(savedDraftStorageKey, serialized);
      savedSuccessfully = true;
      break;
    } catch {
      // Fall back to session storage when the persistent browser quota is full.
    }
  }
  return savedSuccessfully;
}

function clearSavedDraft() {
  let cleared = true;
  let hasStorage = false;
  for (const storage of [getBrowserStorage("localStorage"), getBrowserStorage("sessionStorage")]) {
    if (!storage) continue;
    hasStorage = true;
    cleared = removeStorageValue(storage, savedDraftStorageKey) && cleared;
  }
  return !hasStorage || cleared;
}

function resumeBatchIndex(saved: SavedGeneration) {
  const savedEngineering = saved.checkpoint.engineering;
  const hasDocumentRegistry = Boolean(savedEngineering && typeof savedEngineering === "object" && Array.isArray((savedEngineering as { documentRegistry?: unknown }).documentRegistry));
  const boundedNextBatch = Math.min(saved.nextBatch, pipelineFor(workflowVersion(saved.checkpoint)).length - 1);
  return workflowVersion(saved.checkpoint) === 1 && boundedNextBatch >= 7 && !hasDocumentRegistry ? 7 : boundedNextBatch;
}

function createGenerationId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `generation-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

type ModelConfig = {
  model: string;
  provider: string;
  baseUrl: string;
  apiKey: string;
  configured: boolean;
};

type StoredModelConfig = Partial<ModelConfig> & { savedAt?: number };

const emptyModelConfig: ModelConfig = {
  model: "",
  provider: "",
  baseUrl: "",
  apiKey: "",
  configured: false,
};

const modelConfigStorageKey = "fde-assistant-model-config";
const modelSecretStorageKey = "fde-assistant-model-secret";

type RuntimeSurface = "unknown" | "local" | "hosted";

function isHostedBrowser() {
  if (typeof window === "undefined") return false;
  return !["localhost", "127.0.0.1", "[::1]", "host.docker.internal"].includes(window.location.hostname);
}

function normalizeModelName(model: string) {
  const trimmed = model.trim();
  const normalized = trimmed.toLowerCase();
  if (/^deepseek-v4(?:[-_=\s]+)flash$/.test(normalized)) return "deepseek-v4-flash";
  if (normalized === "deepseek-chat" || normalized === "deepseek-reasoner") return "deepseek-v4-flash";
  return trimmed;
}

function inferModelConfig(model: string): Pick<ModelConfig, "provider" | "baseUrl"> {
  const normalized = model.trim().toLowerCase();

  if (/deepseek/.test(normalized)) {
    return { provider: "DeepSeek", baseUrl: "https://api.deepseek.com/chat/completions" };
  }
  if (/qwen|通义|dashscope/.test(normalized)) {
    return { provider: "通义千问", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions" };
  }
  if (/claude|anthropic/.test(normalized)) {
    return { provider: "Anthropic", baseUrl: "https://api.anthropic.com/v1/messages" };
  }
  if (/gemini|google/.test(normalized)) {
    return { provider: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions" };
  }
  if (/glm|智谱|chatglm/.test(normalized)) {
    return { provider: "智谱 AI", baseUrl: "https://open.bigmodel.cn/api/paas/v4/chat/completions" };
  }
  if (/kimi|moonshot/.test(normalized)) {
    return { provider: "月之暗面", baseUrl: "https://api.moonshot.cn/v1/chat/completions" };
  }
  if (/ollama|llama|mistral/.test(normalized)) {
    return { provider: "Ollama 本地模型", baseUrl: "http://localhost:11434/v1/chat/completions" };
  }
  if (/gpt|openai|^o[1-9]/.test(normalized)) {
    return { provider: "OpenAI", baseUrl: "https://api.openai.com/v1/responses" };
  }

  return { provider: "OpenAI 兼容接口", baseUrl: "https://api.openai.com/v1/chat/completions" };
}

function prepareModelConfig(model: string, provider = "", baseUrl = "") {
  const normalizedModel = normalizeModelName(model);
  const inferred = inferModelConfig(normalizedModel);
  const normalizedProvider = provider.trim() || inferred.provider;
  const normalizedBaseUrl = baseUrl.trim().replace("https://api.deepseek.com/v1/chat/completions", "https://api.deepseek.com/chat/completions") || inferred.baseUrl;
  return { model: normalizedModel, provider: normalizedProvider, baseUrl: normalizedBaseUrl, migrated: normalizedModel !== model.trim() || normalizedBaseUrl !== baseUrl.trim() };
}

function readSavedModelConfig(): ModelConfig | null {
  const candidates: Array<{ config: ModelConfig; savedAt: number }> = [];
  const modelSecretStorage = getBrowserStorage("sessionStorage");
  const rawSecret = modelSecretStorage ? readStorageValue(modelSecretStorage, modelSecretStorageKey) : null;
  const apiKey = rawSecret && rawSecret.length <= modelApiKeyMaxLength ? rawSecret : "";
  if (rawSecret && !apiKey && modelSecretStorage) removeStorageValue(modelSecretStorage, modelSecretStorageKey);

  for (const storage of [getBrowserStorage("localStorage"), getBrowserStorage("sessionStorage")]) {
    if (!storage) continue;
    const raw = readStorageValue(storage, modelConfigStorageKey);
    if (!raw) continue;
    if (!isStoredJsonWithinLimit(raw) || raw.length > savedModelConfigMaxBytes) {
      removeStorageValue(storage, modelConfigStorageKey);
      continue;
    }
    try {
      const parsed = JSON.parse(raw) as StoredModelConfig;
      if (!parsed || typeof parsed.model !== "string" || !parsed.model.trim()) {
        removeStorageValue(storage, modelConfigStorageKey);
        continue;
      }
      const prepared = prepareModelConfig(parsed.model, typeof parsed.provider === "string" ? parsed.provider : "", typeof parsed.baseUrl === "string" ? parsed.baseUrl : "");
      candidates.push({
        config: { model: prepared.model, provider: prepared.provider, baseUrl: prepared.baseUrl, apiKey, configured: parsed.configured !== false },
        savedAt: typeof parsed.savedAt === "number" && Number.isFinite(parsed.savedAt) ? parsed.savedAt : 0,
      });
    } catch {
      removeStorageValue(storage, modelConfigStorageKey);
    }
  }

  return candidates.sort((left, right) => right.savedAt - left.savedAt)[0]?.config ?? null;
}

function emptyProject(rawIdea = ""): Project {
  return {
    title: "",
    idea: rawIdea.trim(),
    oneLiner: "",
    decomposition: {
      facts: [], goal: "", actors: [], scenarios: [], inputs: [], outputs: [], assumptions: [], constraints: [], openQuestions: [], acceptanceCriteria: [], outOfScope: [],
    },
    brief: { problem: "", solution: "", goal: "", constraints: "" },
    users: [],
    flow: [],
    features: [],
    prototype: [],
    tech: { conclusion: "", score: 0, summary: "", stack: [], risks: [], architecture: [], assumptions: [], verificationPlan: [], operationalNotes: [] },
    docs: [],
    engineering: {
      documents: [], directory: [], architectureDecisions: [], frontend: [], backend: [], apiContracts: [], dataEntities: [], stateModels: [], nonFunctionalRequirements: [], aiPlan: [], security: [],
      testing: { strategy: "", levels: [], entryCriteria: [], exitCriteria: [], cases: [], evaluation: [] },
      deployment: { environments: [], configuration: [], pipeline: [], observability: [], rollback: [], backupAndRecovery: [], incidentResponse: [] }, tasks: [], traceability: [],
    },
  };
}

function checkpointPreview(saved: SavedGeneration): Project {
  const empty = emptyProject(saved.idea);
  const cp = saved.checkpoint;
  const preview = { ...empty, ...cp, idea: saved.idea, decomposition: { ...empty.decomposition, ...(isRecord(cp.decomposition) ? cp.decomposition : {}) }, brief: { ...empty.brief, ...(isRecord(cp.brief) ? cp.brief : {}) }, tech: { ...empty.tech, ...(isRecord(cp.tech) ? cp.tech : {}) }, engineering: { ...empty.engineering, ...(isRecord(cp.engineering) ? cp.engineering : {}) } } as Project;
  if (!isRestorableProject(preview, false)) throw new Error("检查点内容结构无效，无法展示或恢复。");
  return preview;
}

export function FDEWorkbench() {
  const [idea, setIdea] = useState("");
  const [generationDepth, setGenerationDepth] = useState<GenerationDepth>("delivery");
  const [pendingGate, setPendingGate] = useState<ReviewGate | null>(null);
  const [historyEntries, setHistoryEntries] = useState<HistoryEntry[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [batchStats, setBatchStats] = useState({ durationMs: 0, calls: 0, inputTokens: 0, outputTokens: 0 });
  const [pauseRequested, setPauseRequested] = useState(false);
  const [impactPending, setImpactPending] = useState(false);
  const [reviewNotes, setReviewNotes] = useState("");
  const [requirementDecisions, setRequirementDecisions] = useState<RequirementDecision[]>([]);
  const pauseRef = useRef(false);
  const ideaEditSequence = useRef(0);

  const [project, setProject] = useState(() => emptyProject());
  const [projectStatus, setProjectStatus] = useState<ProjectStatus>("idle");
  const [activeStage, setActiveStage] = useState<StageId>("decompose");
  const [activePrototype, setActivePrototype] = useState("overview");
  const [generationStep, setGenerationStep] = useState(0);
  const [completedStageCount, setCompletedStageCount] = useState(0);
  const [generationMessage, setGenerationMessage] = useState("输入想法后，点击生成开始一次可追踪的 FDE 分析。");
  const [confirmedStages, setConfirmedStages] = useState<StageId[]>([]);
  const [editingBrief, setEditingBrief] = useState(false);
  const [toast, setToast] = useState("");
  const [modelConfig, setModelConfig] = useState<ModelConfig>(emptyModelConfig);
  const [modelDraft, setModelDraft] = useState<ModelConfig>(emptyModelConfig);
  const [isModelPanelOpen, setIsModelPanelOpen] = useState(true);
  const [modelMessage, setModelMessage] = useState("");
  const [modelTestStatus, setModelTestStatus] = useState<ModelCallMode>("idle");
  const [modelTestMessage, setModelTestMessage] = useState("");
  const [generationMode, setGenerationMode] = useState<GenerationMode>("blocked");
  const [canResumeGeneration, setCanResumeGeneration] = useState(false);
  const [persistenceWarning, setPersistenceWarning] = useState("");
  const [generationIssues, setGenerationIssues] = useState<GenerationIssue[]>([]);
  const [serverRecoveryJobs, setServerRecoveryJobs] = useState<ServerGenerationSummary[]>([]);
  const [serverRecoveryLoading, setServerRecoveryLoading] = useState(false);
  const [runtimeSurface, setRuntimeSurface] = useState<RuntimeSurface>("unknown");
  const [serverModelConfigured, setServerModelConfigured] = useState(false);
  const [serverModelDefaults, setServerModelDefaults] = useState<ModelConfig | null>(null);
  const generationTimers = useRef<number[]>([]);
  const generationRequest = useRef<AbortController | null>(null);
  const generationIdRef = useRef<string | null>(null);
  const generationCheckpointRef = useRef<SavedGeneration | null>(null);
  const toastTimer = useRef<number | null>(null);

  const [deliveryTab, setDeliveryTab] = useState<"documents" | "review">("documents");
  const activeStageIndex = stages.findIndex((stage) => stage.id === activeStage);
  const hasStagePreview = projectStatus === "paused" || projectStatus === "review" || (projectStatus === "error" && completedStageCount > 0);
  const evaluationComplete = hasStagePreview && generationDepth === "evaluation" && (generationCheckpointRef.current?.nextBatch ?? 0) >= 7;
  const isProjectReady = projectStatus === "ready" || projectStatus === "draft";
  const canDownloadReview = isProjectReady || ((projectStatus === "error" || projectStatus === "paused") && (generationCheckpointRef.current?.nextBatch ?? 0) >= 23 && project.engineering.documents.length >= 12);
  const professionalBlockers = project.deliveryReview ? [...projectDeliveryBlockers(project), ...createEngineeringArtifacts(project).issues.filter((item) => item.severity === "blocker").map((item) => `${item.path}：${item.message}`)] : [];
  const canConfirmActiveStage = isProjectReady && project.readiness?.status === "ready" && activeStage === "docs" && professionalBlockers.length === 0 && !stages.every((stage) => confirmedStages.includes(stage.id));
  const canExport = professionalBlockers.length === 0 && isProjectReady && project.readiness?.status === "ready" && stages.every((stage) => confirmedStages.includes(stage.id));
  const selectedPrototype = useMemo(() => project.prototype.find((screen) => screen.id === activePrototype) ?? project.prototype[0] ?? { id: "", label: "", title: "", description: "", cta: "", route: "", layout: [], components: [], states: [], interactions: [], dataBindings: [], accessibility: [] }, [activePrototype, project.prototype]);
  function canViewStage(stage: StageId) {
    if (isProjectReady) return true;
    if (!hasStagePreview) return false;
    return stage === "decompose" ? project.decomposition.facts.length > 0 : stage === "brief" ? Boolean(project.brief.problem) : stage === "users" ? project.users.length > 0 : stage === "flow" ? project.flow.length > 0 : stage === "mvp" ? project.features.length > 0 : stage === "prototype" ? project.prototype.length > 0 : stage === "tech" ? Boolean(project.tech.summary) : project.engineering.apiContracts.length > 0 || project.engineering.documents.length > 0;
  }
  const statusText = projectStatus === "review" ? "待阶段确认" : projectStatus === "paused" ? "已暂停 · 阶段草稿" : projectStatus === "idle" ? "未生成" : projectStatus === "generating" ? "生成中" : projectStatus === "draft" ? "有未确认修改" : projectStatus === "error" ? "生成失败" : "待你确认";
  const healthScore = project.readiness?.score ?? null;
  const isHostedEnvironment = runtimeSurface === "hosted";
  const hasAvailableModelCredential = Boolean(serverModelConfigured || modelConfig.apiKey || modelDraft.apiKey);
  const hostedCredentialMissing = isHostedEnvironment && !hasAvailableModelCredential;
  const activeModelLabel = hostedCredentialMissing ? "请在下方填写当前用户的 API Key" : modelConfig.configured ? `${modelConfig.provider} · ${modelConfig.model}${modelTestStatus === "model" ? "" : " · 生成时自动验证连接"}` : "未配置大模型 · 无法生成报告";
  const modelHeaderState = hostedCredentialMissing ? "待输入密钥" : modelTestStatus === "testing" ? "检测中" : modelTestStatus === "model" ? "已连接" : modelTestStatus === "local" ? "未调用模型" : modelTestStatus === "fallback" ? "连接失败" : modelConfig.configured ? "待测试" : "未配置";
  const modelTestLabel = hostedCredentialMissing ? "需输入模型密钥" : modelTestStatus === "testing" ? "检测中…" : modelTestStatus === "model" ? "真实模型已连接" : modelTestStatus === "local" ? "未调用模型" : modelTestStatus === "fallback" ? "调用失败" : modelConfig.configured ? "待测试" : "未测试";
  const generationModeLabel = generationMode === "model" ? `MODEL · ${modelConfig.model}` : generationMode === "blocked" ? "BLOCKED · 未生成" : "ERROR · 未生成";

  useEffect(() => { void refreshHistory(); }, []);
  useEffect(() => {
    if (pendingGate !== "requirements") return;
    const meta = generationCheckpointRef.current?.checkpoint._workflow;
    const saved = isRecord(meta) ? meta.requirementDecisions : null;
    setRequirementDecisions(validateDecisions(saved, project.decomposition.openQuestions) ? saved : initialDecisions(project.decomposition.openQuestions));
  }, [pendingGate, project.decomposition.openQuestions]);

  useEffect(() => () => {
    generationTimers.current.forEach((timer) => window.clearTimeout(timer));
    generationRequest.current?.abort();
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const hosted = isHostedBrowser();
      setRuntimeSurface(hosted ? "hosted" : "local");
      if (!hosted) return;
      setModelMessage("当前为生产站点：每位用户都可以配置自己的模型和 API Key，密钥仅保存在当前浏览器会话。");
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const restored = readSavedModelConfig();
        if (!restored) return;
        const prepared = prepareModelConfig(restored.model, restored.provider, restored.baseUrl);
        const normalizedRestored: ModelConfig = { ...restored, model: prepared.model, provider: prepared.provider, baseUrl: prepared.baseUrl };
        setModelConfig(normalizedRestored);
        setModelDraft(normalizedRestored);
        if (prepared.migrated) {
          const migratedConfig = JSON.stringify({ ...prepared, migrated: undefined, configured: true, savedAt: modelConfigTimestamp() });
          for (const storage of [getBrowserStorage("localStorage"), getBrowserStorage("sessionStorage")]) {
            if (!storage) continue;
            try {
              storage.setItem(modelConfigStorageKey, migratedConfig);
              break;
            } catch {
              // Try the other browser storage location.
            }
          }
          setModelMessage(`已将旧模型配置更新为 ${prepared.model}，请重新测试连接。`);
        }
      } catch {
        setModelMessage("已有配置无法读取，请重新填写。");
      }
    }, 0);

    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const restoreFromServer = async () => {
      const hasLocalRecovery = Boolean(readSavedProject() || readSavedDraft() || readSavedGeneration());
      setServerRecoveryLoading(true);
      try {
        const listResponse = await fetch("/api/generate", { headers: { Accept: "application/json" }, redirect: "error" });
        const listPayload = await listResponse.json().catch(() => ({})) as { jobs?: ServerGenerationSummary[]; runtime?: RuntimeSurface; serverModelConfigured?: boolean; serverModel?: { model?: string; provider?: string; baseUrl?: string } | null };
        if (!cancelled) {
          if (listPayload.runtime === "hosted" || listPayload.runtime === "local") setRuntimeSurface(listPayload.runtime);
          if (typeof listPayload.serverModelConfigured === "boolean") setServerModelConfigured(listPayload.serverModelConfigured);
          if (listPayload.serverModelConfigured && listPayload.serverModel && typeof listPayload.serverModel.model === "string" && typeof listPayload.serverModel.provider === "string" && typeof listPayload.serverModel.baseUrl === "string") {
            const serverDefaults: ModelConfig = { model: listPayload.serverModel.model, provider: listPayload.serverModel.provider, baseUrl: listPayload.serverModel.baseUrl, apiKey: "", configured: true };
            setServerModelDefaults(serverDefaults);
            // The server intentionally ignores browser model fields when it
            // uses the server credential. Keep the visible configuration in
            // sync unless this browser has supplied a per-user API Key.
            setModelConfig((current) => current.apiKey ? current : serverDefaults);
            setModelDraft((current) => current.apiKey ? current : serverDefaults);
          }
          if (listPayload.runtime === "hosted") {
            setModelMessage(listPayload.serverModelConfigured ? "生产站点支持每位用户使用自己的 API Key，也可以使用站点服务端默认密钥。" : "生产站点支持每位用户配置自己的模型和 API Key；当前尚未配置服务端默认密钥。");
          }
        }
        if (!listResponse.ok || hasLocalRecovery) return;
        const jobs = Array.isArray(listPayload.jobs)
          ? listPayload.jobs.filter((job): job is ServerGenerationSummary => Boolean(job) && (job.status === "failed" || job.status === "running" || job.status === "paused" || job.status === "succeeded") && Number.isInteger(job.nextBatch) && job.nextBatch > 0 && job.nextBatch <= 24 && /^[A-Za-z0-9_-]{8,128}$/.test(job.generationId)).slice(0, 5)
          : [];
        if (!cancelled) setServerRecoveryJobs(jobs);
      } catch {
        // Server-side recovery is best effort; keep the empty state if storage is unavailable.
      } finally {
        if (!cancelled) setServerRecoveryLoading(false);
      }
    };
    void restoreFromServer();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const saved = readSavedProject();
        const draft = readSavedDraft();
        const restored = saved && draft
          ? Date.parse(saved.savedAt) >= Date.parse(draft.savedAt) ? saved : draft
          : saved ?? draft;
        if (!restored) return;
        const restoredSavedProject = restored === saved;
        generationIdRef.current = restored.generationId ?? null;
        generationCheckpointRef.current = null;
        setPersistenceWarning("");
        setIdea(restored.idea);
        setProject(restored.project);
        setImpactPending(!restored.project.readiness);
        setProjectStatus(restoredSavedProject && !saved?.draft && restored.project.readiness?.status === "ready" ? "ready" : "draft");
        setActiveStage(restored.confirmedStages.at(-1) ? stages[Math.min(stages.findIndex((stage) => stage.id === restored.confirmedStages.at(-1)) + 1, stages.length - 1)].id : "decompose");
        setConfirmedStages(restored.confirmedStages);
        setGenerationStep(generationPhases.length);
        setCompletedStageCount(generationPhases.length);
        setGenerationMode("model");
        setGenerationMessage(`${restoredSavedProject && !saved?.draft ? "已恢复本机保存的项目" : "已恢复本机草稿"}“${restored.project.title || "未命名项目"}”，最近保存于 ${new Date(restored.savedAt).toLocaleString("zh-CN")}。需求变更须同步更新下游方案，完整版本请评审后确认交付。`);
      } catch {
        clearSavedProject();
        clearSavedDraft();
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        if (readSavedProject() || readSavedDraft()) return;
        const saved = readSavedGeneration();
        if (!saved || !saved.idea || !saved.model || !Number.isInteger(saved.nextBatch) || saved.nextBatch <= 0 || saved.nextBatch > pipelineFor(workflowVersion(saved.checkpoint)).length || !saved.checkpoint || typeof saved.checkpoint !== "object") return;
        const batchIndex = resumeBatchIndex(saved);
        if (batchIndex <= 0 || batchIndex >= 24) return;
        const checkpointSaved = saveGenerationCheckpoint(saved);
        generationCheckpointRef.current = saved;
        setPersistenceWarning(checkpointSaved ? "" : "本机检查点无法写入浏览器存储；当前页面仍可继续，完成后请立即导出，刷新后将无法从本机恢复。");
        setIdea(saved.idea);
      setGenerationDepth(saved.depth ?? "delivery");
      setPendingGate(pendingReviewGate(batchIndex, saved.checkpoint));
      setProject(checkpointPreview(saved));
        setGenerationStep(pipelineFor(workflowVersion(saved.checkpoint))[batchIndex]?.phaseIndex ?? 0);
        setCompletedStageCount(pipelineFor(workflowVersion(saved.checkpoint))[batchIndex - 1]?.completedStageCount ?? 0);
        setProjectStatus(pendingReviewGate(batchIndex, saved.checkpoint) ? "review" : "paused");
        setGenerationMode("model");
        setGenerationMessage(`发现 ${saved.model} 保存的生成检查点，已完成前 ${batchIndex} 个批次；点击继续后会自动验证模型连接，并从工程文档或后续失败位置恢复。`);
        setCanResumeGeneration(true);
      } catch {
        // A malformed checkpoint is ignored without replacing the user's input.
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!isProjectReady || !project.provenance || !project.readiness) return;
    const saved = saveProjectSnapshot(idea, project, confirmedStages, generationIdRef.current ?? undefined, projectStatus === "draft");
    if (saved) {
      const checkpointCleared = generationCheckpointRef.current ? clearGenerationCheckpoint() : true;
      if (checkpointCleared) {
        generationCheckpointRef.current = null;
        setPersistenceWarning("");
      } else {
        setPersistenceWarning("本机项目状态已保存，但旧生成检查点无法清除；刷新后不会自动覆盖当前项目，请检查浏览器存储权限。");
      }
    } else {
      setPersistenceWarning(generationCheckpointRef.current
        ? "本机未能保存最新项目状态；当前页面结果仍可导出。生成检查点仍保留，请检查浏览器存储权限。"
        : "本机未能保存最新项目状态；当前页面结果仍可导出，请检查浏览器存储权限。生成检查点（如有）不会因此被清除。");
    }
  }, [confirmedStages, idea, isProjectReady, project, projectStatus]);

  useEffect(() => {
    if (projectStatus !== "draft" || !project.provenance || project.readiness) return;
    const saved = saveDraftSnapshot(idea, project, confirmedStages, generationIdRef.current ?? undefined);
    setPersistenceWarning(saved ? "" : "本机未能保存当前草稿；当前页面结果仍可继续编辑，请检查浏览器存储权限后再刷新。");
  }, [confirmedStages, idea, project, projectStatus]);

  useEffect(() => () => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
  }, []);

  function clearGenerationTimers() {
    generationTimers.current.forEach((timer) => window.clearTimeout(timer));
    generationTimers.current = [];
  }

  function notify(message: string) {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      toastTimer.current = null;
      setToast("");
    }, 2600);
  }

  async function restoreServerGeneration(generationId: string) {
    if (projectStatus === "generating" || !await archiveCurrent()) return;
    setServerRecoveryLoading(true);
    try {
      const response = await fetch(`/api/generate?generationId=${encodeURIComponent(generationId)}`, { headers: { Accept: "application/json" }, redirect: "error" });
      if (!response.ok) {
        notify("服务端任务暂时无法读取，请稍后重试。");
        return;
      }
      const detail = await response.json() as { idea?: unknown; model?: unknown; nextBatch?: unknown; checkpoint?: unknown; project?: unknown; generationId?: unknown; status?: unknown };
      const nextBatch = typeof detail.nextBatch === "number" ? detail.nextBatch : -1;
      if (typeof detail.idea !== "string" || typeof detail.model !== "string" || typeof detail.generationId !== "string" || !Number.isInteger(nextBatch)) {
        notify("服务端任务数据不完整，无法安全恢复。");
        return;
      }
      generationIdRef.current = detail.generationId;
      if (detail.status === "succeeded" && isRestorableProject(detail.project)) {
        clearSavedDraft();
        const savedProject = saveProjectSnapshot(detail.idea, detail.project, [], detail.generationId, false);
        generationCheckpointRef.current = null;
        setPersistenceWarning(savedProject ? "" : "服务端项目已恢复，但浏览器无法保存本机副本；请先导出结果或检查浏览器存储权限。");
        setIdea(detail.idea);
        setProject(detail.project);
        setProjectStatus("ready");
        setConfirmedStages([]);
        setGenerationStep(generationPhases.length);
        setCompletedStageCount(generationPhases.length);
        setGenerationMode("model");
        setCanResumeGeneration(false);
        setGenerationMessage(savedProject
          ? `已恢复服务端项目“${detail.project.title}”，请评审各阶段后确认交付基线。`
          : `已恢复服务端项目“${detail.project.title}”，但浏览器无法保存本机副本；服务端结果仍保留，请先导出或检查浏览器存储权限。`);
        setServerRecoveryJobs([]);
        notify(savedProject ? "已恢复服务端项目。" : "已恢复服务端项目，但本机副本保存失败。");
        return;
      }
      if (!isRecord(detail.checkpoint)) {
        notify("服务端任务没有可恢复的检查点。");
        return;
      }
      const saved: SavedGeneration = { idea: detail.idea, model: detail.model, nextBatch, checkpoint: detail.checkpoint, generationId: detail.generationId };
      const batchIndex = resumeBatchIndex(saved);
      if (batchIndex <= 0 || batchIndex >= 24) {
        notify("服务端检查点已完成或位置无效，请选择已完成项目恢复。");
        return;
      }
      const checkpointSaved = saveGenerationCheckpoint(saved);
      generationCheckpointRef.current = saved;
      setPersistenceWarning(checkpointSaved
        ? ""
        : "浏览器无法保存本机检查点，但服务端仍保留该任务；继续生成时会直接使用服务端记录，请勿更换项目想法。");
      setIdea(saved.idea);
      setGenerationDepth(saved.depth ?? "delivery");
      setPendingGate(pendingReviewGate(batchIndex, saved.checkpoint));
      setProject(checkpointPreview(saved));
      setGenerationStep(pipelineFor(workflowVersion(saved.checkpoint))[batchIndex]?.phaseIndex ?? 0);
      setCompletedStageCount(pipelineFor(workflowVersion(saved.checkpoint))[batchIndex - 1]?.completedStageCount ?? 0);
      setProjectStatus(pendingReviewGate(batchIndex, saved.checkpoint) ? "review" : "paused");
      setGenerationMode("model");
      setGenerationMessage(`已恢复 ${saved.model} 的服务端检查点，前 ${batchIndex} 个批次已保存；点击生成后从失败位置继续。`);
      setCanResumeGeneration(true);
      setServerRecoveryJobs([]);
      if (!checkpointSaved) {
        setGenerationMessage(`浏览器无法保存 ${saved.model} 的本机检查点；服务端仍保留前 ${batchIndex} 个批次，点击继续时会直接从服务端恢复，请勿更换项目想法。`);
      }
      notify(checkpointSaved ? "已恢复服务端检查点。" : "已恢复服务端检查点；本机存储失败，将使用服务端记录继续。");
    } catch {
      notify("服务端任务恢复失败，请检查网络后重试。");
    } finally {
      setServerRecoveryLoading(false);
    }
  }

  function getEffectiveModelConfig() {
    if (isHostedEnvironment && serverModelConfigured && !modelDraft.apiKey && serverModelDefaults) {
      return { ...serverModelDefaults, apiKey: "" };
    }
    const prepared = prepareModelConfig(modelDraft.model, modelDraft.provider, modelDraft.baseUrl);
    return {
      model: prepared.model,
      provider: prepared.provider,
      baseUrl: prepared.baseUrl,
      apiKey: modelDraft.apiKey,
    };
  }

  function describeModelConnection(result: ModelConnectionResult, config: Omit<ModelConfig, "configured">) {
    if (result.mode === "model") return `连接成功：${result.provider ?? config.provider} · ${result.model ?? config.model}`;
    if (result.mode === "local") return result.error ?? "未检测到可调用凭据，当前为本地模式。";
    return result.error ?? "连接失败，生成时不会展示项目报告。";
  }

  function autoConfigureModel() {
    const model = normalizeModelName(modelDraft.model);
    if (!model) {
      setModelMessage("先输入模型名称，例如 deepseek-v4-flash 或 gpt-5.6。");
      return;
    }

    const inferred = inferModelConfig(model);
    setModelDraft((current) => ({ ...current, model, ...inferred }));
    setModelTestStatus("idle");
    setModelTestMessage("");
    setModelMessage(model !== modelDraft.model.trim() ? `旧模型别名已更新为 ${model}，并已识别为 ${inferred.provider}。` : `已识别为 ${inferred.provider}，接口地址已自动填入，可按实际服务修改。`);
  }

  async function testModelConnection() {
    const config = getEffectiveModelConfig();
    if (!config.model) {
      setModelTestStatus("fallback");
      setModelTestMessage("请先输入模型名称，再测试连接。");
      return;
    }
    if (!config.baseUrl) {
      setModelTestStatus("fallback");
      setModelTestMessage("请先填写模型接口地址，再测试连接。");
      return;
    }
    if (isHostedEnvironment && !serverModelConfigured && !config.apiKey) {
      setModelTestStatus("fallback");
      setModelTestMessage("请在下方填写当前用户的 API Key，保存配置后再测试连接。");
      return;
    }

    setModelConfig({ ...config, configured: true });
    setModelTestStatus("testing");
    setModelTestMessage("正在向服务端发起连接测试…");
    const requestController = new AbortController();
    const requestTimeout = window.setTimeout(() => requestController.abort(), 10_000);
    try {
      const result = await probeModelConnection(config, requestController.signal);
      setModelTestStatus(result.mode);
      setModelTestMessage(describeModelConnection(result, config));
    } catch (error) {
      setModelTestStatus("fallback");
      setModelTestMessage(error instanceof Error && error.name === "AbortError" ? "检测超时（10 秒），请检查网络、接口地址或代理设置。" : "无法连接 FDE 服务端，生成时不会展示项目报告。");
    } finally {
      window.clearTimeout(requestTimeout);
    }
  }

  function saveModelConfig() {
    const prepared = prepareModelConfig(modelDraft.model, modelDraft.provider, modelDraft.baseUrl);
    const model = prepared.model;
    if (!model) {
      setModelMessage("模型名称不能为空。");
      return;
    }

    const nextConfig: ModelConfig = {
      ...modelDraft,
      model,
      provider: prepared.provider,
      baseUrl: prepared.baseUrl,
      apiKey: modelDraft.apiKey,
      configured: true,
    };

    const localStorage = getBrowserStorage("localStorage");
    const sessionStorage = getBrowserStorage("sessionStorage");
    let configPersisted = false;
    let secretPersisted = !nextConfig.apiKey;
    const serializedConfig = JSON.stringify({
      model: nextConfig.model,
      provider: nextConfig.provider,
      baseUrl: nextConfig.baseUrl,
      configured: true,
      savedAt: modelConfigTimestamp(),
    });
    for (const storage of [localStorage, sessionStorage]) {
      if (!storage) continue;
      try {
        storage.setItem(modelConfigStorageKey, serializedConfig);
        configPersisted = true;
        break;
      } catch {
        // The active page still uses the new config; try the other storage below.
      }
    }
    if (sessionStorage) {
      if (nextConfig.apiKey) {
        try {
          sessionStorage.setItem(modelSecretStorageKey, nextConfig.apiKey);
          secretPersisted = true;
        } catch {
          // Keep the active page usable without claiming the key survived a refresh.
        }
      } else {
        secretPersisted = removeStorageValue(sessionStorage, modelSecretStorageKey);
      }
    }
    const persisted = configPersisted && secretPersisted;

    const effectiveConfig = isHostedEnvironment && serverModelConfigured && !nextConfig.apiKey && serverModelDefaults ? serverModelDefaults : nextConfig;
    setModelConfig(effectiveConfig);
    setModelDraft(nextConfig);
    setModelTestStatus("idle");
    setModelTestMessage("");
    setModelMessage(persisted
      ? isHostedEnvironment ? `配置已保存：${nextConfig.provider} · ${nextConfig.model}。每位用户可使用自己的 API Key。` : `配置已保存：${nextConfig.provider} · ${nextConfig.model}`
      : "配置已应用到当前页面，但浏览器存储不可用；刷新后可能需要重新填写 API Key。");
    notify(persisted ? "大模型配置已保存，生成时会显示当前配置。" : "配置已应用，但未能持久化；请勿刷新页面并尽快测试连接。");
  }

  function clearModelConfig() {
    const localStorage = getBrowserStorage("localStorage");
    const sessionStorage = getBrowserStorage("sessionStorage");
    const localCleared = !localStorage || removeStorageValue(localStorage, modelConfigStorageKey);
    const secretCleared = !sessionStorage || removeStorageValue(sessionStorage, modelSecretStorageKey);
    const fallbackConfig = isHostedEnvironment && serverModelConfigured && serverModelDefaults ? serverModelDefaults : emptyModelConfig;
    setModelConfig(fallbackConfig);
    setModelDraft(fallbackConfig);
    setModelTestStatus("idle");
    setModelTestMessage("");
    const cleared = localCleared && secretCleared;
    setModelMessage(cleared
      ? "已清除模型配置；未配置真实模型时不会生成项目报告。"
      : "当前页面配置已清除，但浏览器未能删除全部持久化配置；请检查浏览器存储权限。");
    notify(cleared ? "大模型配置已清除。" : "当前页面配置已清除，但持久化配置删除失败。");
  }

  async function refreshHistory() {
    try { setHistoryEntries(await readHistory()); setHistoryError(""); }
    catch { setHistoryError("项目历史无法写入当前浏览器，请先保存恢复包再新建或重新生成。"); }
  }

  async function archiveProject(saved: SavedProject) {
    try {
      await saveHistory({ id: `${saved.generationId ?? "project"}-${Date.parse(saved.savedAt)}`, title: saved.project.title || "未命名项目", idea: saved.idea, savedAt: saved.savedAt, kind: "project", payload: saved });
      await refreshHistory();
      return true;
    } catch { setHistoryError("历史版本保存失败，请先保存恢复包后再切换项目。"); return false; }
  }

  async function archiveCheckpoint(saved: SavedGeneration) {
    try {
      const savedAt = new Date().toISOString();
      await saveHistory({ id: `${saved.generationId ?? "checkpoint"}-batch-${saved.nextBatch}`, title: typeof saved.checkpoint.title === "string" ? saved.checkpoint.title : saved.idea, idea: saved.idea, savedAt, kind: "checkpoint", payload: saved });
      await refreshHistory();
      return true;
    } catch { setHistoryError("检查点历史保存失败，当前检查点仍可保存为恢复包。"); return false; }
  }

  async function archiveCurrent() {
    if (isProjectReady && project.title) return archiveProject({ version: 1, idea, project, confirmedStages, savedAt: new Date().toISOString(), generationId: generationIdRef.current ?? undefined, draft: projectStatus === "draft" });
    const saved = generationCheckpointRef.current ?? readSavedGeneration();
    return saved ? archiveCheckpoint(saved) : true;
  }

  function resetWorkflowControls() {
    ideaEditSequence.current += 1;
    pauseRef.current = false;
    setPauseRequested(false);
    setPendingGate(null);
    setReviewNotes("");
    setRequirementDecisions([]);
    setImpactPending(false);
    setBatchStats({ durationMs: 0, calls: 0, inputTokens: 0, outputTokens: 0 });
  }

  function restoreCheckpoint(saved: SavedGeneration) {
    if (!isRecord(saved.checkpoint) || typeof saved.idea !== "string" || saved.idea.trim().length < 6 || typeof saved.model !== "string" || !Number.isInteger(saved.nextBatch) || saved.nextBatch < 1 || saved.nextBatch > 24 || (saved.generationId !== undefined && !isValidGenerationId(saved.generationId))) throw new Error("恢复包检查点无效。");
    const preview = checkpointPreview(saved);
    resetWorkflowControls();
    clearSavedProject();
    clearSavedDraft();
    generationCheckpointRef.current = saved;
    generationIdRef.current = saved.generationId ?? null;
    const next = resumeBatchIndex(saved);
    const version = workflowVersion(saved.checkpoint);
    const gate = pendingReviewGate(next, saved.checkpoint);

    setGenerationDepth(saved.depth ?? "delivery");
    setIdea(saved.idea);
    setProject(preview);
    setProjectStatus(gate ? "review" : "paused");
    setPendingGate(gate);
    setCompletedStageCount(pipelineFor(version)[next - 1]?.completedStageCount ?? 0);
    setGenerationStep(pipelineFor(version)[next]?.phaseIndex ?? 0);
    setGenerationMode("model");
    setConfirmedStages([]);
    setActiveStage("decompose");
    setCanResumeGeneration(true);
    setGenerationMessage("阶段检查点已恢复，请检查已完成内容后继续；正式交付仍需完整审计。");
    setPersistenceWarning(saveGenerationCheckpoint(saved) ? "" : "当前检查点只能保留在页面内，请立即保存恢复包。");
  }

  async function restoreHistoryEntry(entry: HistoryEntry) {
    if (projectStatus === "generating") return;
    if (!await archiveCurrent()) return;
    try {
      if (entry.kind === "checkpoint") { restoreCheckpoint(entry.payload as SavedGeneration); return; }
      const saved = entry.payload as SavedProject;
      if (!saved || saved.version !== 1 || typeof saved.idea !== "string" || !isRestorableProject(saved.project, false) || saved.project.idea.trim() !== saved.idea.trim()) throw new Error("历史项目结构不完整。");
      resetWorkflowControls();
      clearGenerationCheckpoint();
      clearSavedDraft();
      generationCheckpointRef.current = null;
      generationIdRef.current = saved.generationId ?? null;
      setIdea(saved.idea);
      setProject(saved.project);
      setProjectStatus(saved.draft || saved.project.readiness?.status !== "ready" ? "draft" : "ready");
      setImpactPending(!saved.project.readiness);
      setConfirmedStages(normalizeConfirmedStages(saved.confirmedStages));
      setCompletedStageCount(8);
      setGenerationStep(8);
      setCanResumeGeneration(false);
      setGenerationMode("model");
      setActiveStage("decompose");
      setGenerationMessage("已恢复历史版本，继续评审或修改；其他版本仍保留在项目历史中。");
      setPersistenceWarning(saveProjectSnapshot(saved.idea, saved.project, saved.confirmedStages, saved.generationId, saved.draft) ? "" : "浏览器无法保存当前版本，请保存恢复包。");
    } catch (error) { notify(error instanceof Error ? error.message : "恢复失败。"); }
  }

  async function removeHistoryEntry(entry: HistoryEntry) {
    if (!window.confirm(`删除历史版本“${entry.title}”？此操作无法撤销。当前项目和服务端任务不会被删除。`)) return;
    try { await deleteHistory(entry.id); await refreshHistory(); }
    catch { notify("历史版本删除失败。"); }
  }

  function exportRecoveryPackage() {
    const saved = generationCheckpointRef.current;
    const payload = isProjectReady ? { kind: "project", payload: { version: 1, idea, project, confirmedStages, savedAt: new Date().toISOString(), generationId: generationIdRef.current ?? undefined, draft: projectStatus === "draft" } } : saved ? { kind: "checkpoint", payload: saved } : null;
    if (!payload) { notify("当前没有可保存的项目或检查点。"); return; }
    const file = new Blob([JSON.stringify({ format: "fde-recovery", version: 1, ...payload }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = "FDE-阶段草稿恢复包.json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify("恢复包已保存；其中不包含模型密钥，阶段草稿仍需评审和完整审计。");
  }

  async function importRecoveryPackage(file?: File) {
    if (!file || projectStatus === "generating") return;
    if (file.size > savedProjectMaxBytes) { notify("恢复包不能超过 4 MB。"); return; }
    try {
      const bundle = JSON.parse(await file.text()) as { format?: string; version?: number; kind?: string; payload?: unknown };
      if (bundle.format !== "fde-recovery" || bundle.version !== 1 || (bundle.kind !== "project" && bundle.kind !== "checkpoint")) throw new Error("请选择有效的 FDE 恢复包。");
      await restoreHistoryEntry({ id: createGenerationId(), title: "导入版本", idea: "", savedAt: new Date().toISOString(), kind: bundle.kind, payload: bundle.payload });
    } catch (error) { notify(error instanceof Error ? error.message : "恢复包读取失败。"); }
  }

  async function reviseRequirements(fromBrief = false) {
    const changes = fromBrief ? `问题：${project.brief.problem}；方案假设：${project.brief.solution}；目标：${project.brief.goal}；边界：${project.brief.constraints}` : reviewNotes.trim();
    if (!changes) return;
    const revisedIdea = `${idea}\n本次修订（替代与其冲突的原始描述）：${changes}`;
    if (revisedIdea.length > 1000) { notify("修订后输入超过 1000 字，请精简原始想法或修改说明后再生成。"); return; }
    if (!await archiveCurrent()) return;
    clearGenerationCheckpoint(); clearSavedProject(); clearSavedDraft();
    generationCheckpointRef.current = null;
    generationIdRef.current = null;
    resetWorkflowControls();
    setIdea(revisedIdea);
    setProject(emptyProject(revisedIdea));
    setProjectStatus("idle");
    setCanResumeGeneration(false);
    setConfirmedStages([]);
    setCompletedStageCount(0);
    setGenerationMode("blocked");
    setActiveStage("decompose");
    setGenerationMessage("修订已保存为新版本输入。请点击生成，重新确认需求；旧方案已保留，不会与新需求混用。");
    setEditingBrief(false);
    notify("需求修订已应用，点击生成开始更新方案。");
  }

  async function generateProject(confirmedGate?: ReviewGate) {
    if (evaluationComplete) { notify("方案评估已完成，请选择完整工程交付再继续。"); return; }
    if (pendingGate && confirmedGate !== pendingGate) { notify("请先检查当前阶段，点击阶段确认后继续。"); return; }
    const rawIdea = idea.trim();
    if (rawIdea.length < 6) {
      notify("请至少输入 6 个字，描述你想为谁解决什么问题。");
      return;
    }
    setPersistenceWarning("");
    let checkpoint: Record<string, unknown> = {};
    let startBatch = 0;
    let generationId = canResumeGeneration && generationIdRef.current ? generationIdRef.current : createGenerationId();
    let serverCheckpointPersisted = false;
    let browserCheckpointPersisted = false;
    try {
      const saved = readSavedGeneration();
      if (saved && saved.idea === rawIdea && Number.isInteger(saved.nextBatch) && saved.nextBatch > 0 && saved.nextBatch <= 24 && saved.checkpoint && typeof saved.checkpoint === "object") {
        checkpoint = saved.checkpoint;
        startBatch = resumeBatchIndex(saved);
        generationId = saved.generationId && /^[A-Za-z0-9_-]{8,128}$/.test(saved.generationId) ? saved.generationId : generationId;
        generationCheckpointRef.current = saved;
        browserCheckpointPersisted = true;
      } else if (canResumeGeneration && generationCheckpointRef.current?.idea === rawIdea) {
        checkpoint = generationCheckpointRef.current.checkpoint;
        startBatch = resumeBatchIndex(generationCheckpointRef.current);
        generationId = generationCheckpointRef.current.generationId && /^[A-Za-z0-9_-]{8,128}$/.test(generationCheckpointRef.current.generationId) ? generationCheckpointRef.current.generationId : generationId;
      } else {
        generationCheckpointRef.current = null;
        if (!clearGenerationCheckpoint()) setPersistenceWarning("旧生成检查点无法从浏览器存储中清除；当前页面会按新想法生成，但刷新前请检查浏览器存储权限。");
      }
    } catch {
      generationCheckpointRef.current = null;
      if (!clearGenerationCheckpoint()) setPersistenceWarning("旧生成检查点无法从浏览器存储中清除；当前页面会按新想法生成，但刷新前请检查浏览器存储权限。");
    }

    const version = startBatch > 0 ? workflowVersion(checkpoint) : 2;
    const batches = pipelineFor(version);
    const boundaryGate = reviewGate(startBatch, version);
    if (confirmedGate && boundaryGate === confirmedGate) {
      const meta = isRecord(checkpoint._workflow) ? checkpoint._workflow : {};
      const continuedDecisions = confirmedGate === "requirements" ? deferUnansweredQuestions(project.decomposition.openQuestions, requirementDecisions) : requirementDecisions;
      const approvals = Array.isArray(meta.approvals) ? meta.approvals.filter((gate) => gate === "requirements" || gate === "product") : [];
      checkpoint = { ...checkpoint, _workflow: { ...meta, version, ...(confirmedGate === "requirements" && meta.professionalDelivery === true ? { requirementDecisions: continuedDecisions } : {}), approvals: [...new Set([...approvals, confirmedGate])] } };
      const saved = { depth: generationDepth, idea: rawIdea, model: modelConfig.model, generationId, nextBatch: startBatch, checkpoint } satisfies SavedGeneration;
      generationCheckpointRef.current = saved;
      browserCheckpointPersisted = saveGenerationCheckpoint(saved);
      setPendingGate(null);
    }
    const effectiveConfirmedGate = boundaryGate && pendingReviewGate(startBatch, checkpoint) === null ? boundaryGate : confirmedGate;

    const hasCheckpoint = startBatch > 0 && Object.keys(checkpoint).length > 0;
    const savedProject = readSavedProject();
    if (savedProject && savedProject.idea !== rawIdea && !clearSavedProject()) setPersistenceWarning("旧项目副本无法从浏览器存储中清除；当前页面会按新想法生成，但刷新前请检查浏览器存储权限。");
    if (!modelConfig.configured && !serverModelConfigured) {
      if (!hasCheckpoint) {
        setProject(emptyProject(rawIdea));
        setCompletedStageCount(0);
        setConfirmedStages([]);
      }
      setProjectStatus("error");
      setGenerationMode("blocked");
      setGenerationMessage(hasCheckpoint ? "模型配置尚未恢复或已被清除；检查点仍已保留，请保存模型配置后直接继续。" : "未配置可调用的大模型，系统不会使用演示数据生成报告。请先保存模型配置。");
      setModelMessage("请先配置大模型；没有真实模型响应时，不生成项目落地包。");
      setCanResumeGeneration(hasCheckpoint);
      notify("请先配置大模型，再生成项目落地包。");
      return;
    }
    if (isHostedEnvironment && !serverModelConfigured && !modelConfig.apiKey) {
      setProjectStatus("error");
      setGenerationMode("blocked");
      setGenerationMessage(`${hasCheckpoint ? `已保留前 ${startBatch} 个通过校验的批次。` : ""}当前没有可用模型密钥，请在大模型配置中填写并保存当前用户的 API Key。`);
      setModelTestStatus("fallback");
      setModelTestMessage("请在大模型配置中填写并保存当前用户的 API Key，再测试连接或继续生成。");
      setCanResumeGeneration(hasCheckpoint);
      notify("请先配置当前用户的模型密钥。");
      return;
    }
    if (generationRequest.current) {
      notify("模型连接或生成请求正在进行，请稍候。");
      return;
    }
    if (modelTestStatus === "testing") {
      notify("模型连接正在检测，请稍候。");
      return;
    }

    clearGenerationTimers();
    pauseRef.current = false;
    setPauseRequested(false);
    if (!hasCheckpoint) setBatchStats({ durationMs: 0, calls: 0, inputTokens: 0, outputTokens: 0 });
    if (modelTestStatus !== "model") {
      const preflightController = new AbortController();
      generationRequest.current = preflightController;
      const preflightTimeout = window.setTimeout(() => preflightController.abort(), 10_000);
      setProjectStatus("generating");
      setGenerationMode("blocked");
      setGenerationMessage(hasCheckpoint ? `正在验证 ${modelConfig.model} 连接；通过后将自动从第 ${startBatch + 1} 个批次继续…` : `正在验证 ${modelConfig.model} 连接；通过后将自动开始生成…`);
      setCanResumeGeneration(false);
      setModelTestStatus("testing");
      setModelTestMessage("正在自动执行生成前连接检查…");

      try {
        const result = await probeModelConnection(modelConfig, preflightController.signal);
        if (result.mode !== "model") {
          const message = describeModelConnection(result, modelConfig);
          setProjectStatus("error");
          setGenerationMode(result.mode === "local" ? "blocked" : "error");
          setGenerationMessage(`${message}${hasCheckpoint ? ` 已保留前 ${startBatch} 个通过校验的批次，可修正配置后直接继续。` : ""}`);
          setCanResumeGeneration(hasCheckpoint);
          setModelTestStatus(result.mode);
          setModelTestMessage(message);
          notify("模型连接失败，生成检查点未被清除。");
          return;
        }
        setModelTestStatus("model");
        setModelTestMessage(describeModelConnection(result, modelConfig));
      } catch (error) {
        const message = error instanceof Error && error.name === "AbortError" ? "生成前连接检查超时（10 秒），请检查网络、接口地址或代理设置。" : "无法连接 FDE 服务端，请检查本地服务是否正常运行。";
        setProjectStatus("error");
        setGenerationMode("error");
        setGenerationMessage(`${message}${hasCheckpoint ? ` 已保留前 ${startBatch} 个通过校验的批次，可修正配置后直接继续。` : ""}`);
        setCanResumeGeneration(hasCheckpoint);
        setModelTestStatus("fallback");
        setModelTestMessage(message);
        notify("连接检查失败，生成检查点未被清除。");
        return;
      } finally {
        window.clearTimeout(preflightTimeout);
        if (generationRequest.current === preflightController) generationRequest.current = null;
      }
    }

    if (!hasCheckpoint && !await archiveCurrent()) return;
    const requestController = new AbortController();
    generationRequest.current = requestController;
    generationIdRef.current = generationId;
    setPendingGate(null);
    setProjectStatus("generating");
    const projectStorageCleared = clearSavedProject();
    const draftStorageCleared = clearSavedDraft();
    if (!projectStorageCleared || !draftStorageCleared) setPersistenceWarning("旧项目副本未能完全清除；当前页面仍会继续生成，但刷新后可能恢复旧版本，请检查浏览器存储权限。");
    setProject(emptyProject(rawIdea));
    setGenerationStep(batches[startBatch]?.phaseIndex ?? 0);
    setCompletedStageCount(startBatch > 0 ? batches[startBatch - 1].completedStageCount : 0);
    setGenerationMode("model");
    setGenerationIssues([]);
    setGenerationMessage(startBatch > 0 ? `已恢复前 ${startBatch} 个生成批次，正在从失败位置继续…` : `正在通过 ${modelConfig.model} 启动可恢复的分批生成…`);
    setConfirmedStages([]);
    setEditingBrief(false);
    setActiveStage("decompose");
    setActivePrototype("overview");
    setCanResumeGeneration(false);

    try {
      for (let batchIndex = startBatch; batchIndex < batches.length; batchIndex += 1) {
        const batch = batches[batchIndex];
        setGenerationStep(batch.phaseIndex);
        setGenerationMessage(`${batch.message}（批次 ${batchIndex + 1} / ${batches.length}）`);
        const requestBody = JSON.stringify({
          idea: rawIdea,
          model: modelConfig.model,
          provider: modelConfig.provider,
          baseUrl: modelConfig.baseUrl,
          apiKey: modelConfig.apiKey,
          stage: batch.stage,
          workflowVersion: version,
          professionalDelivery: startBatch === 0 || (isRecord(checkpoint._workflow) && checkpoint._workflow.professionalDelivery === true),
          ...(batchIndex === startBatch && effectiveConfirmedGate === "requirements" && isRecord(checkpoint._workflow) && Array.isArray(checkpoint._workflow.requirementDecisions) ? { requirementDecisions: checkpoint._workflow.requirementDecisions } : {}),
          ...(batchIndex === startBatch && effectiveConfirmedGate ? { confirmedGate: effectiveConfirmedGate } : {}),
          generationId,
          nextBatch: batchIndex + 1,
          ...(batch.stage === "engineering-document" ? { documentIndex: "documentIndex" in batch ? batch.documentIndex : undefined } : {}),
          ...(!serverCheckpointPersisted ? { checkpoint } : {}),
        });
        let response: Response | null = null;
        let data: {
          mode?: GenerationResponseMode;
          project?: Project;
          checkpoint?: Record<string, unknown>;
          model?: string;
          provider?: string;
          error?: string;
          retryable?: boolean;
          stageLabel?: string;
          completedStageCount?: number;
          generationId?: string;
          checkpointPersisted?: boolean;
          issues?: GenerationIssue[];
          failureKind?: GenerationFailureKind;
        } = {};
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const batchController = new AbortController();
          const abortFromParent = () => batchController.abort();
          requestController.signal.addEventListener("abort", abortFromParent, { once: true });
          const timeout = window.setTimeout(() => batchController.abort(), BATCH_TIMEOUT_MS);
          try {
            response = await fetch("/api/generate", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: requestBody,
              redirect: "error",
              signal: batchController.signal,
            });
            data = await response.json().catch(() => ({})) as typeof data;
          } catch (error) {
            if (!requestController.signal.aborted && batchController.signal.aborted) throw new Error("当前批次请求超过 420 秒，已保留检查点，请稍后继续。");
            throw error;
          } finally {
            window.clearTimeout(timeout);
            requestController.signal.removeEventListener("abort", abortFromParent);
          }
          const retryableResponse = response.status === 429 || response.status === 503 || (response.status === 409 && data.retryable === true);
          if (!retryableResponse || attempt === 2) break;
          const retryAfterHeader = Number(response.headers.get("Retry-After"));
          const retryAfter = Number.isFinite(retryAfterHeader) ? Math.max(1, Math.min(30, Math.ceil(retryAfterHeader))) : Math.min(30, 2 ** attempt * 2);
          setGenerationMessage(`${data.error ?? "服务暂时繁忙"} 将在 ${retryAfter} 秒后自动重试当前批次（${attempt + 2}/3）。`);
          await waitForGenerationRetry(retryAfter * 1000, requestController.signal);
        }
        if (!response) throw new Error("当前批次没有收到服务端响应。");

        if ((data.mode === "partial" || data.mode === "model") && data.checkpoint) {
          generationId = typeof data.generationId === "string" ? data.generationId : generationId;
          generationIdRef.current = generationId;
          serverCheckpointPersisted = data.checkpointPersisted === true;
          checkpoint = data.checkpoint;
          const meta = isRecord(checkpoint._workflow) ? checkpoint._workflow : {};
          const metrics = Array.isArray(meta.metrics) ? meta.metrics.filter(isRecord) : [];
          const calls = metrics.flatMap((metric) => Array.isArray(metric.calls) ? metric.calls.filter(isRecord) : []);
          setBatchStats({ durationMs: metrics.reduce((total, metric) => total + (typeof metric.durationMs === "number" ? metric.durationMs : 0), 0), calls: calls.length, inputTokens: calls.reduce((total, call) => total + (typeof call.inputTokens === "number" ? call.inputTokens : 0), 0), outputTokens: calls.reduce((total, call) => total + (typeof call.outputTokens === "number" ? call.outputTokens : 0), 0) });
          const completed = typeof data.completedStageCount === "number" ? data.completedStageCount : batch.phaseIndex + 1;
          setCompletedStageCount(completed);
          const savedCheckpoint = { depth: generationDepth, idea: rawIdea, model: modelConfig.model, generationId, nextBatch: batchIndex + 1, checkpoint } satisfies SavedGeneration;
          const checkpointSaved = saveGenerationCheckpoint(savedCheckpoint);
          generationCheckpointRef.current = savedCheckpoint;
          browserCheckpointPersisted = checkpointSaved;
          setPersistenceWarning(checkpointSaved
            ? ""
            : serverCheckpointPersisted
              ? "本机无法保存检查点，但服务端已保留；当前页面可继续生成，完成后请导出结果。"
              : "本机和服务端都未能保存检查点；当前页面仍可继续，但请勿刷新，完成后请立即导出结果。");
          if (data.mode === "model" && data.project) {
            const savedProject = saveProjectSnapshot(rawIdea, data.project, [], generationId, false);
            if (savedProject) {
              const draftCleared = clearSavedDraft();
              const checkpointCleared = clearGenerationCheckpoint();
              generationCheckpointRef.current = checkpointCleared ? null : generationCheckpointRef.current;
              setPersistenceWarning(draftCleared && checkpointCleared ? "" : "本机完整项目已保存，但旧草稿或生成检查点未能完全清除；刷新后将优先恢复最新项目，请检查浏览器存储权限。");
            } else if (checkpointSaved) {
              clearSavedDraft();
              setPersistenceWarning("本机项目副本保存失败，但完整检查点已保留；请先导出结果或清理浏览器存储空间。");
            } else if (serverCheckpointPersisted) {
              setPersistenceWarning("本机项目副本保存失败，但服务端检查点已保留；请先导出结果或清理浏览器存储空间。");
            } else {
              setPersistenceWarning("本机项目和检查点都无法持久化；当前页面结果仍可导出，请勿刷新。");
            }
            await archiveProject({ version: 1, idea: rawIdea, project: data.project, confirmedStages: [], savedAt: new Date().toISOString(), generationId });
            setImpactPending(false);
            setGenerationIssues([]);
            setProject(data.project);
            setActiveStage("docs");
            setProjectStatus("ready");
            setGenerationStep(generationPhases.length);
            setCompletedStageCount(generationPhases.length);
            setGenerationMessage(data.project.deliveryReview?.semantic.failureReason
              ? "方案文档已生成并通过结构检查；部分语义审计证据待人工核查。可以直接下载待评审方案，相关记录已附在包内。" + (savedProject ? "" : " 本机保存失败，请立即下载保存。")
              : savedProject
              ? `项目落地包已由 ${modelConfig.model} 分批生成并通过开发准入审计，等待你评审并确认交付基线。`
              : checkpointSaved
                ? `项目落地包已由 ${modelConfig.model} 分批生成并通过开发准入审计，但浏览器存储空间不足；完整检查点已保留，请先导出或清理空间。`
                : `项目落地包已由 ${modelConfig.model} 分批生成并通过开发准入审计，但浏览器无法保存项目或检查点；请立即导出结果并清理浏览器存储空间。`);
            setModelTestStatus("model");
            setModelTestMessage(`最近生成调用成功：${data.provider ?? modelConfig.provider} · ${data.model ?? modelConfig.model}`);
            notify(savedProject
              ? `${data.project.title} 已生成，可以开始确认。`
              : checkpointSaved
                ? `${data.project.title} 已生成，但本机保存失败；检查点已保留。`
                : `${data.project.title} 已生成，但本机无法保存；请立即导出结果。`);
            return;
          }
          const next = batchIndex + 1;
          const gate = reviewGate(next, version);
          const evaluationDone = generationDepth === "evaluation" && next === 7;
          if (gate || evaluationDone || pauseRef.current) {
            setProject(checkpointPreview(savedCheckpoint));
            setProjectStatus(gate ? "review" : "paused");
            setPendingGate(gate);
            setCanResumeGeneration(true);
            setActiveStage(gate === "product" ? "mvp" : evaluationDone ? "tech" : "decompose");
            setGenerationMessage(gate === "requirements" ? "需求草稿已完成，请核对事实、目标、角色、范围和待确认问题；确认后生成流程与 MVP。" : gate === "product" ? "产品草稿已完成，请核对流程、功能和页面；确认后生成技术方案。" : evaluationDone ? "方案评估已完成，可保存草稿；选择完整工程交付后继续生成契约和文档。" : "已在当前批次完成后暂停，检查点已保留，可以继续生成。");
            pauseRef.current = false;
            setPauseRequested(false);
            await archiveCheckpoint(savedCheckpoint);
            return;
          }
          continue;
        }

        const resumable = batchIndex > 0 && generationCheckpointRef.current?.idea === rawIdea;
        const message = [data.error ?? "当前批次生成失败。", resumable ? browserCheckpointPersisted || serverCheckpointPersisted ? `已保留前 ${batchIndex} 个通过校验的批次，再次点击可从这里继续。` : `前 ${batchIndex} 个批次仅保留在当前页面内，请勿刷新，修复配置后立即继续。` : "当前没有可恢复的检查点，请重新开始。"].join(" ");
        if (resumable && generationCheckpointRef.current) setProject(checkpointPreview(generationCheckpointRef.current));
        setProjectStatus("error");
        setGenerationMode(data.mode === "local" ? "blocked" : "error");
        setGenerationIssues(data.issues ?? []);
        setGenerationMessage(message);
        setCanResumeGeneration(resumable);
        setActiveStage(stages[batch.phaseIndex].id);
        if (data.mode === "local") {
          setModelTestStatus("local");
          setModelTestMessage(data.error ?? "未检测到可调用的真实模型。");
        } else if (data.failureKind === "connection_error" || data.mode === "fallback") {
          setModelTestStatus("fallback");
          setModelTestMessage(data.error ?? "模型连接或供应商请求失败。");
        } else {
          const failureLabel = data.failureKind === "parse_error" ? "JSON 解析" : data.failureKind === "schema_error" ? "字段结构" : data.failureKind === "quality_error" ? "内容质量" : "生成处理";
          setModelTestStatus("model");
          setModelTestMessage(`模型连接正常；当前批次因${failureLabel}校验未通过而暂停。`);
        }
        return;
      }
      setProjectStatus("error");
      setGenerationMode("error");
      setGenerationIssues([]);
      setGenerationMessage("生成批次已经结束，但没有返回通过开发准入审计的完整项目包。");
    } catch (error) {
      if (requestController.signal.aborted) return;
      const message = error instanceof Error ? error.message : "无法连接 FDE 服务端。";
      const resumable = generationCheckpointRef.current?.idea === rawIdea && Object.keys(generationCheckpointRef.current.checkpoint).length > 0;
      if (resumable && generationCheckpointRef.current) setProject(checkpointPreview(generationCheckpointRef.current));
      setProjectStatus("error");
      setGenerationMode("error");
      setGenerationMessage(`${message} ${resumable ? browserCheckpointPersisted || serverCheckpointPersisted ? "已保留最后一个通过校验的检查点，再次点击可继续。" : "最后一个检查点仅保留在当前页面内，请勿刷新并先修复浏览器存储。" : "当前没有可恢复的检查点，请重新开始。"}`);
      setCanResumeGeneration(resumable);
      setModelTestStatus("fallback");
      setModelTestMessage(message);
    } finally {
      if (generationRequest.current === requestController) generationRequest.current = null;
    }
  }

  async function resetForNewGeneration() {
    if (!await archiveCurrent()) return;
    resetWorkflowControls();
    clearGenerationTimers();
    generationRequest.current?.abort();
    generationRequest.current = null;
    const checkpointCleared = clearGenerationCheckpoint();
    const projectCleared = clearSavedProject();
    const draftCleared = clearSavedDraft();
    const storageCleared = checkpointCleared && projectCleared && draftCleared;
    generationIdRef.current = null;
    generationCheckpointRef.current = null;
    setPersistenceWarning(storageCleared ? "" : "浏览器无法完全清除上一次生成结果；当前页面已重置，但刷新后可能恢复旧数据，请检查浏览器存储权限。");
    // Starting a new version preserves the server task for recovery.
    setProject(emptyProject(idea));
    setProjectStatus("idle");
    setGenerationStep(0);
    setCompletedStageCount(0);
    setGenerationMode("blocked");
    setGenerationIssues([]);
    setCanResumeGeneration(false);
    setGenerationMessage("旧版本已保留在项目历史中，请修改或重新输入想法后生成新版本。");
    setConfirmedStages([]);
    setEditingBrief(false);
    setActiveStage("decompose");
    setActivePrototype("overview");
    notify("旧版本已保存，可开始生成新版本。");
    window.requestAnimationFrame(() => {
      const input = document.getElementById("idea-input") as HTMLTextAreaElement | null;
      input?.focus();
      input?.select();
    });
  }

  async function resetProject() {
    if (!await archiveCurrent()) return;
    resetWorkflowControls();
    clearGenerationTimers();
    generationRequest.current?.abort();
    generationRequest.current = null;
    const checkpointCleared = clearGenerationCheckpoint();
    const projectCleared = clearSavedProject();
    const draftCleared = clearSavedDraft();
    const storageCleared = checkpointCleared && projectCleared && draftCleared;
    generationIdRef.current = null;
    generationCheckpointRef.current = null;
    setPersistenceWarning(storageCleared ? "" : "浏览器无法完全清除旧数据；当前页面已创建空白项目，但刷新后可能恢复旧数据，请检查浏览器存储权限。");
    // Starting a new version preserves the server task for recovery.
    setIdea("");
    setProject(emptyProject());
    setProjectStatus("idle");
    setGenerationStep(0);
    setCompletedStageCount(0);
    setGenerationMode("blocked");
    setGenerationIssues([]);
    setCanResumeGeneration(false);
    setGenerationMessage("输入想法后，点击生成开始一次可追踪的 FDE 分析。");
    setConfirmedStages([]);
    setEditingBrief(false);
    setActiveStage("decompose");
    setActivePrototype("overview");
    notify("已创建一个新的空白项目。");
  }

  function confirmStage() {
    if (!isProjectReady) return;
    if (!project.readiness || project.readiness.status !== "ready") {
      notify("当前内容尚未通过开发准入审计，请先重新审计修改。");
      return;
    }
    if (activeStage !== "docs") { setActiveStage("docs"); return; }
    if (professionalBlockers.length) { notify("请先处理专业交付评审中的阻断项。"); return; }
    if (project.deliveryReview) setProject((current) => ({ ...current, deliveryReview: { ...current.deliveryReview!, approvals: { ...current.deliveryReview!.approvals, confirmedAt: new Date().toISOString() } } }));
    setConfirmedStages(stages.map((stage) => stage.id));
    setEditingBrief(false);
    notify("交付基线已确认，可以导出正式工程交付包。");
  }

  function updateBrief(field: keyof Project["brief"], value: string) {
    if (!impactPending) void archiveCurrent();
    setImpactPending(true);
    setProject((current) => { const next = { ...current, brief: { ...current.brief, [field]: value } }; delete next.readiness; delete next.deliveryReview; return next; });
    setProjectStatus("draft");
    setConfirmedStages([]);
    const projectCleared = clearSavedProject();
    const draftCleared = clearSavedDraft();
    if (!projectCleared || !draftCleared) setPersistenceWarning("旧项目副本未能完全清除；本次编辑仍在当前页面和草稿中，但刷新后可能恢复旧版本，请检查浏览器存储权限。");
  }

  function updateDeliveryReview(review: DeliveryReview) {
    setProject((current) => ({ ...current, deliveryReview: review }));
    setConfirmedStages([]);
  }

  function reAuditDraft() {
    if (impactPending) { notify("需求已修改，流程、功能、原型和工程方案需要更新；请点击同步更新下游方案。"); return; }
    try {
      const readiness = auditProject(project);
      setProject((current) => ({ ...current, readiness }));
      setProjectStatus(readiness.status === "ready" ? "ready" : "draft");
      setConfirmedStages([]);
      setActiveStage("decompose");
      if (readiness.status === "ready") {
        const draftCleared = clearSavedDraft();
        setPersistenceWarning(draftCleared ? "" : "审计已通过，但旧草稿副本无法清除；当前页面结果可继续使用，请检查浏览器存储权限。");
        notify(draftCleared ? "修改已通过自动审计，请评审各阶段后确认交付基线。" : "修改已通过审计，但旧草稿清除失败。");
      } else {
        notify("修改仍包含审计问题，请根据开发准入审查结果继续修订。");
      }
    } catch {
      notify("重新审计失败，请检查项目说明内容后重试。");
    }
  }

  async function exportMarkdownPackage(purpose: "formal" | "review" = "formal") {
    if (purpose === "review" && (!canDownloadReview || impactPending)) { notify("请先完成文档生成；需求修改后请更新方案再下载。"); return; }
    if (purpose === "formal" && !canExport) {
      notify("项目尚未通过开发准入审查，不能导出工程交付包。");
      return;
    }
    try {
      const files = createMarkdownDocuments(project, { purpose });
      const blob = createMarkdownZip(files);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      const safeTitle = project.title.replace(/[\\/:*?"<>|]+/g, "-").trim() || "fde-project";
      link.download = `${safeTitle}-${purpose === "review" ? "方案草稿-待技术评审" : "FDE工程文档包"}.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      // Give the browser time to start the download before releasing the
      // object URL. Immediate revocation can cancel downloads in Safari and
      // in embedded browser surfaces.
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      notify(`${purpose === "review" ? "方案已下载，可交给开发人员评审" : "正式工程交付包已导出"}，共 ${files.length} 个文件。`);
    } catch {
      notify("Markdown 工程文档包生成失败，请稍后重试。");
    }
  }

  async function copySummary() {
    if (!isProjectReady) {
      notify("请先生成项目落地包，再复制摘要。");
      return;
    }
    try {
      if (!navigator.clipboard) throw new Error("clipboard-unavailable");
      await navigator.clipboard.writeText(`${project.title}\n${project.oneLiner}\n\n技术结论：${project.tech.conclusion}`);
      notify("项目摘要已复制。");
    } catch {
      notify("当前浏览器不允许访问剪贴板，请手动复制页面内容。");
    }
  }

  async function handleIdeaChange(nextIdea: string) {
    if (projectStatus === "generating") return;
    const editSequence = ++ideaEditSequence.current;
    if ((isProjectReady || hasStagePreview || projectStatus === "error") && !await archiveCurrent()) return;
    if (editSequence !== ideaEditSequence.current) return;
    setIdea(nextIdea);
    setGenerationStep(0);
    setCompletedStageCount(0);

    // The idea is the identity of the generated package. Never leave a
    // previously generated or failed package attached to a new idea, or the
    // user could review/export a package for different input.
    if (isProjectReady || projectStatus === "error" || hasStagePreview) {
      resetWorkflowControls();
      const checkpointCleared = clearGenerationCheckpoint();
      const projectCleared = clearSavedProject();
      const draftCleared = clearSavedDraft();
      const storageCleared = checkpointCleared && projectCleared && draftCleared;
      generationIdRef.current = null;
      generationCheckpointRef.current = null;
      setCanResumeGeneration(false);
      setPersistenceWarning(storageCleared ? "" : "旧项目或检查点未能完全清除；当前页面已切换到新想法，请检查浏览器存储权限。");
      setProject(emptyProject(nextIdea));
      setProjectStatus("idle");
      setGenerationMode("blocked");
      setGenerationIssues([]);
      setConfirmedStages([]);
      setActiveStage("decompose");
      setActivePrototype("overview");
      setEditingBrief(false);
      setGenerationMessage("项目想法已修改，旧版本保留在项目历史中，请重新生成。");
    } else {
      const checkpointCleared = clearGenerationCheckpoint();
      const projectCleared = clearSavedProject();
      const draftCleared = clearSavedDraft();
      setCanResumeGeneration(false);
      generationCheckpointRef.current = null;
      setPersistenceWarning(checkpointCleared && projectCleared && draftCleared ? "" : "旧项目或检查点未能完全清除；当前页面会按新想法生成，请检查浏览器存储权限。");
    }
  }

  return (
    <div className="fde-shell">
      <aside className="side-rail">
        <div className="brand-lockup">
          <span className="brand-mark">FDE</span>
          <div><h1>FDE助手</h1><p>From idea to build</p></div>
        </div>

        <button className="new-project" type="button" onClick={() => void resetProject()} disabled={projectStatus === "generating"}><span>＋</span> 新建项目</button>

        <p className="rail-label">项目工作流</p>
        <nav className="stage-nav" aria-label="项目工作流阶段">
          {stages.map((stage, index) => (
            <button className={`stage-button ${activeStage === stage.id ? "is-active" : ""}`} key={stage.id} type="button" onClick={() => setActiveStage(stage.id)} disabled={!canViewStage(stage.id)}>
              <span className="stage-index">{String(index + 1).padStart(2, "0")}</span>
              <span className="stage-name">{stage.label}</span>
              <span className="stage-hint">{stage.hint}</span>
            </button>
          ))}
        </nav>

        <section className={`model-settings ${modelTestStatus === "model" ? "is-connected" : ""}`} aria-label="大模型配置">
          <button className="model-settings-trigger" type="button" onClick={() => setIsModelPanelOpen((current) => !current)} aria-expanded={isModelPanelOpen}>
            <span className="model-settings-icon">AI</span>
            <span className="model-settings-copy"><strong>大模型配置</strong><small>{modelConfig.configured ? `${modelConfig.provider} · ${modelConfig.model}` : "点击输入模型并自动配置"}</small></span>
            <span className="model-settings-state">{modelHeaderState}</span>
            <span className="model-settings-caret" aria-hidden="true">{isModelPanelOpen ? "−" : "+"}</span>
          </button>
          {isModelPanelOpen ? <div className="model-settings-body">
            <label className="model-field"><span>模型名称</span><input aria-label="模型名称" value={modelDraft.model} maxLength={200} onChange={(event) => { setModelDraft((current) => ({ ...current, model: event.target.value })); setModelTestStatus("idle"); setModelTestMessage(""); }} placeholder="如：deepseek-v4-flash" autoComplete="off" /></label>
            <button className="model-auto-button" type="button" onClick={autoConfigureModel}>✦ 自动识别配置</button>
            <label className="model-field"><span>服务商</span><input aria-label="服务商" value={modelDraft.provider} maxLength={120} onChange={(event) => { setModelDraft((current) => ({ ...current, provider: event.target.value })); setModelTestStatus("idle"); setModelTestMessage(""); }} placeholder="自动识别或手动填写" /></label>
            <label className="model-field"><span>接口地址</span><input aria-label="接口地址" value={modelDraft.baseUrl} maxLength={2048} onChange={(event) => { setModelDraft((current) => ({ ...current, baseUrl: event.target.value })); setModelTestStatus("idle"); setModelTestMessage(""); }} placeholder="模型服务的 API 地址" autoComplete="off" /></label>
            <label className="model-field"><span>API Key <em>{isHostedEnvironment ? "每位用户可单独配置，仅保存在当前浏览器会话" : "远程接口需要，本地模型可省略"}</em></span><input aria-label="API Key" type="password" value={modelDraft.apiKey} maxLength={4096} onChange={(event) => { setModelDraft((current) => ({ ...current, apiKey: event.target.value })); setModelTestStatus("idle"); setModelTestMessage(""); }} placeholder="输入当前用户的模型密钥" autoComplete="new-password" /></label>
            <div className="model-status-row"><span>最近调用状态</span><strong className={`model-status-value model-status-${modelTestStatus}`}>{modelTestLabel}</strong></div>
            {modelMessage ? <p className="model-auto-message" role="status">{modelMessage}</p> : null}
            {modelTestMessage ? <p className={`model-test-message model-test-${modelTestStatus}`} role="status">{modelTestMessage}</p> : null}
            <p className={isHostedEnvironment ? "model-production-note" : "model-secret-note"}>{isHostedEnvironment ? "每位用户都可以配置自己的 API Key；密钥仅保存在当前浏览器会话，随当前用户请求发送，不会写入站点配置、项目报告或项目文件。" : "API Key 仅保存在当前浏览器会话，不会写入项目报告或项目文件。"}</p>
            <div className="model-form-actions"><button className="model-test-button" type="button" onClick={testModelConnection} disabled={modelTestStatus === "testing"}>测试连接</button><button className="model-save-button" type="button" onClick={saveModelConfig}>保存配置</button><button className="model-clear-button" type="button" onClick={clearModelConfig}>清除</button></div>
          </div> : null}
        </section>

        <div className="rail-bottom"><strong>FDE 工作方式</strong><p>先澄清，再设计；先验证，再开发。每个结论都留下依据、假设和下一步。</p></div>
      </aside>

      <main className="main-canvas">
        <header className="topbar">
          <div className="breadcrumbs"><span>我的项目</span><b>›</b><strong>{isProjectReady ? project.title : "新项目"}</strong><span className={`project-status status-${projectStatus}`}>{statusText}</span></div>
          <div className="top-actions"><button className="ghost-button" type="button" onClick={exportRecoveryPackage} disabled={!isProjectReady && !generationCheckpointRef.current}>保存草稿 / 恢复包</button><label className="ghost-button recovery-import">导入恢复包<input type="file" accept="application/json,.json" onChange={(event) => void importRecoveryPackage(event.target.files?.[0])} disabled={projectStatus === "generating"} /></label><button className="ghost-button" type="button" onClick={copySummary} disabled={!isProjectReady}>复制摘要</button><button className="export-button markdown-export-button" type="button" onClick={() => void exportMarkdownPackage(canExport ? "formal" : "review")} disabled={!canDownloadReview || impactPending}>↓ {canExport ? "导出工程交付包" : "下载方案（待技术评审）"}</button>{!canExport ? <span className="export-hint">{impactPending ? "需求变更待更新" : !canDownloadReview ? "文档生成完成后可下载" : professionalBlockers.length ? "技术事项由开发人员评审，不影响下载方案" : "可先下载方案交给开发人员"}</span> : null}</div>
        </header>

        <div className="content-wrap">
          <section className="intro-row">
            <div><div className="eyebrow">FDE PROJECT WORKBENCH · MVP</div><h2>让一个想法，走完它该走的路。</h2><p>输入一句自然语言，FDE助手会把模糊愿望拆成产品决策、用户流程、可点击原型和开发团队能执行的工程文档。</p></div>
            <div className="trust-pill"><span className="trust-dot" />结构化产物 · 可追溯 · 人在环</div>
          </section>

          <section className="idea-card" aria-label="想法输入">
            <div className="idea-copy">
              <h3>从你的想法开始</h3>
              <p>先不用考虑技术怎么实现，只要告诉我你想为谁解决什么问题。</p>
              <textarea id="idea-input" className="idea-input" value={idea} maxLength={1000} disabled={projectStatus === "generating"} onChange={(event) => handleIdeaChange(event.target.value)} placeholder="例如：我想做一个帮助小团队管理客户跟进的工具……" aria-label="输入你的软件想法" />
              <label className="depth-choice">生成深度<select aria-label="生成深度" value={generationDepth} disabled={projectStatus === "generating"} onChange={(event) => setGenerationDepth(event.target.value as GenerationDepth)}><option value="evaluation">方案评估：需求、MVP、原型与技术风险</option><option value="delivery">完整工程交付：契约、测试、任务与正式文档</option></select></label>
              <div className="idea-footer"><span className="idea-meta">{idea.length} / 1000 字 · {projectStatus === "generating" ? "正在分批生成并保存检查点" : isProjectReady ? generationModeLabel : activeModelLabel}</span><button className="generate-button" type="button" onClick={() => void generateProject()} disabled={projectStatus === "generating" || pendingGate !== null || evaluationComplete}>{projectStatus === "generating" ? "正在生成当前批次…" : evaluationComplete ? "选择完整工程交付后继续" : canResumeGeneration ? "从检查点继续生成  ↗" : "生成项目落地包  ↗"}</button></div>
            </div>
            <p className="input-note">请只输入真实业务背景和目标。系统不内置项目样例，也不会在模型不可用时生成演示数据。</p>
          </section>

          <section className="current-task" aria-label="当前任务"><div><span className="eyebrow">当前任务</span><h3>{impactPending ? "需求已变更，更新下游方案" : pendingGate ? pendingGate === "requirements" ? "需求草稿已生成，等待确认" : "产品方案已生成，等待确认" : evaluationComplete ? "方案评估已完成" : projectStatus === "generating" ? "正在生成并保存检查点" : canExport ? "当前版本可以交付" : isProjectReady ? "方案已生成，可以下载分享" : projectStatus === "error" || projectStatus === "paused" ? completedStageCount > 0 ? "检查点已保留，可继续生成" : "生成暂停，请检查输入或配置" : "输入业务背景，开始项目"}</h3><p>{pendingGate === "requirements" ? "可以直接按现有信息继续；有需要修改的地方，用自己的话补充即可。" : pendingGate === "product" ? "核对核心流程、MVP 与原型，确认后进入工程设计。" : impactPending ? "更新后的方案需要重新审计，才能确认交付。" : isProjectReady ? canExport ? "交付基线已确认，可下载文档、契约、验收与评审附件。" : professionalBlockers.length ? "你可以先下载方案，技术检查和风险验证交给开发人员处理。" : "可以下载方案；正式交付可由开发人员进一步确认。" : evaluationComplete ? "可浏览评估结果；切换为完整工程交付后继续。" : "生成过程会在关键决策点暂停，请确认后继续。"}</p></div>{projectStatus === "error" && canResumeGeneration ? <button className="confirm-button" type="button" onClick={() => void generateProject()}>重试当前批次 →</button> : pendingGate ? <button className="confirm-button" type="button" onClick={() => document.getElementById("stage-review")?.scrollIntoView({ behavior: "smooth", block: "start" })}>前往阶段确认 →</button> : isProjectReady ? <button className="confirm-button" type="button" onClick={() => { setActiveStage("docs"); setDeliveryTab("review"); }}>{canExport ? "查看交付记录" : "下载与分享方案 →"}</button> : null}</section>

          <section className={`generation-panel generation-${projectStatus}`} aria-label="生成状态" aria-live="polite">
            <div className="generation-head"><div><span className="eyebrow">WORKFLOW STATUS</span><strong>{projectStatus === "generating" ? "正在生成可执行项目包" : projectStatus === "idle" ? "等待你的输入" : projectStatus === "error" ? "生成暂停或失败" : hasStagePreview ? "阶段草稿已保存" : "项目包已就绪"}</strong><p>{generationMessage}</p>{persistenceWarning ? <p className="generation-persistence-warning" role="alert">{persistenceWarning}</p> : null}</div><div className="generation-meta"><span className={`generation-mode generation-mode-${generationMode}`}>{generationModeLabel}</span><span className="generation-count">{completedStageCount} / {stages.length} 阶段</span></div></div>
            {batchStats.calls > 0 ? <details className="runtime-details"><summary>查看运行详情</summary><p className="generation-stats">已完成批次耗时 {Math.round(batchStats.durationMs / 1000)} 秒 · 模型调用 {batchStats.calls} 次 · 已报告输入 / 输出 tokens：{batchStats.inputTokens} / {batchStats.outputTokens}（未报告 usage 的调用不计入）</p></details> : null}
            <div className="generation-track"><span style={{ width: `${(completedStageCount / stages.length) * 100}%` }} /></div>
            <div className="generation-phases">{generationPhases.map((phase, index) => { const phaseState = projectStatus === "generating" ? index < generationStep ? "is-done" : index === generationStep ? "is-current" : "" : isProjectReady || index < completedStageCount ? "is-done" : ""; return <div className={`generation-phase ${phaseState}`} key={`phase-${index}-${phase.label}`}><span>{phaseState === "is-done" ? "✓" : String(index + 1).padStart(2, "0")}</span>{phase.label}</div>; })}</div>
          </section>

          {projectStatus === "generating" ? <div className="workflow-controls"><button className="ghost-button" type="button" disabled={pauseRequested} onClick={() => { pauseRef.current = true; setPauseRequested(true); }}>{pauseRequested ? "当前批次完成后暂停…" : "完成当前批次后暂停"}</button></div> : null}
          {pendingGate ? <section id="stage-review" className="review-gate" aria-label="阶段确认"><h3>{pendingGate === "requirements" ? "看看是否符合你的想法" : "看看功能范围是否合适"}</h3><p>没有需要修改的地方，直接继续。有想补充的内容，用自己的话写在下面即可。</p><textarea aria-label="阶段补充说明" value={reviewNotes} maxLength={500} onChange={(event) => setReviewNotes(event.target.value)} placeholder="可选：例如主要给谁用、想增加什么功能、不需要哪些内容……" /><div className="stage-action-buttons">{reviewNotes.trim() ? <button className="confirm-button" type="button" onClick={() => void reviseRequirements()}>按我的补充更新方案 →</button> : <button className="confirm-button" type="button" onClick={() => void generateProject(pendingGate)}>按现有信息继续 →</button>}</div><p className="data-boundary-note">未明确的信息会保留为待确认事项，不会作为你已确认的事实。</p></section> : null}
          {impactPending ? <section className="review-gate" role="status"><h3>需求已变更，下游方案待更新</h3><p>需要复核：角色与场景、核心流程、MVP 功能、原型、技术选型、接口与数据模型、测试、任务和文档。当前版本不能作为正式交付导出。</p><button className="confirm-button" type="button" onClick={() => void reviseRequirements(true)}>同步更新下游方案</button></section> : null}
          <details className="project-history" aria-label="项目历史"><summary>项目历史与版本 · {historyEntries.length} 个记录</summary><p>新建、重新生成和阶段暂停会保留版本；历史保存在当前设备浏览器中。</p>{historyError ? <p role="alert">{historyError}</p> : null}{historyEntries.length ? historyEntries.map((entry) => <div className="history-row" key={entry.id}><div><strong>{entry.title}</strong><small>{new Date(entry.savedAt).toLocaleString("zh-CN")} · {entry.kind === "project" ? "项目版本" : "阶段检查点"}</small></div><button className="ghost-button" type="button" disabled={projectStatus === "generating"} onClick={() => void restoreHistoryEntry(entry)}>恢复</button><button className="text-button" type="button" onClick={() => void removeHistoryEntry(entry)}>删除版本</button></div>) : <p>尚无历史版本。</p>}</details>
          {serverRecoveryJobs.length > 0 ? <details className="server-recovery-card" aria-label="服务端可恢复任务"><summary>可恢复任务 · {serverRecoveryJobs.length} 个</summary><div><span className="eyebrow">SERVER RECOVERY</span><h3>发现可恢复的历史任务</h3><p>请选择要恢复的任务；系统不会自动覆盖当前输入或项目。</p></div><div className="server-recovery-list">{serverRecoveryJobs.map((job) => <div className="server-recovery-item" key={job.generationId}><div><strong>{job.idea}</strong><span>{job.status === "succeeded" ? "已完成项目" : job.status === "running" ? "处理中" : job.status === "paused" ? "已暂停检查点" : "失败检查点"} · {job.model}</span>{job.error ? <small>{job.error}</small> : null}</div><button className="ghost-button" type="button" onClick={() => void restoreServerGeneration(job.generationId)} disabled={serverRecoveryLoading || projectStatus === "generating"}>{serverRecoveryLoading ? "读取中…" : job.status === "succeeded" ? "恢复项目" : "恢复检查点"}</button></div>)}</div><button className="text-button" type="button" onClick={() => setServerRecoveryJobs([])} disabled={serverRecoveryLoading || projectStatus === "generating"}>忽略这些任务</button></details> : null}

          <div className="progress-strip" aria-label="项目生成进度">
            {stages.map((stage, index) => <button className={`progress-item ${index < completedStageCount ? "is-done" : ""} ${activeStage === stage.id ? "is-active" : ""}`} key={stage.id} type="button" onClick={() => setActiveStage(stage.id)} disabled={!canViewStage(stage.id)}><span className="progress-number">{index < completedStageCount ? "✓" : index + 1}</span><span>{stage.label}<small>{impactPending && stage.id !== "brief" ? "需更新" : confirmedStages.includes(stage.id) ? "已确认" : projectStatus === "error" && index < completedStageCount ? "草稿已保存" : canViewStage(stage.id) ? "待评审" : projectStatus === "generating" && index === completedStageCount ? "生成中" : "未开始"}</small></span></button>)}
          </div>

          {canDownloadReview && activeStage === "docs" ? <nav className="delivery-tabs" aria-label="交付工作区"><button type="button" aria-pressed={deliveryTab === "documents"} onClick={() => setDeliveryTab("documents")}>工程文档</button><button type="button" aria-pressed={deliveryTab === "review"} onClick={() => setDeliveryTab("review")}>下载与分享</button></nav> : null}
          <div className="report-grid">
            <section className="report-card">{projectStatus === "idle" ? renderEmptyStage() : projectStatus === "generating" ? renderGeneratingStage(generationStep) : projectStatus === "error" && !canViewStage(activeStage) ? <ErrorStage message={generationMessage} issues={generationIssues} hasCheckpoint={completedStageCount > 0} onReset={resetForNewGeneration} onResume={() => void generateProject()} /> : <><div className="data-boundary-note report-source-note">来源：客户本次输入 + {project.provenance?.label ?? "模型响应"}；未连接外部业务数据。<strong className="report-review-state">{impactPending ? "当前版本需更新" : confirmedStages.includes(activeStage) ? "当前阶段已确认" : "当前阶段待评审"}</strong></div>{hasStagePreview ? <p className="data-boundary-note">阶段草稿 · 已完成批次校验，尚未通过完整交付审计。</p> : null}{activeStage === "docs" && canDownloadReview && deliveryTab === "review" ? <><section className="simple-handoff"><h3>{isProjectReady ? "你的方案已经整理好了" : "文档已生成，可先下载待审计草稿"}</h3><p>先看看目标用户、核心功能和范围是否符合你的想法，再下载整个方案包交给开发人员。你不需要填写技术表格。</p><button className="confirm-button" type="button" disabled={impactPending} onClick={() => void exportMarkdownPackage("review")}>下载方案，交给开发人员 →</button><p className="data-boundary-note">下载包会标注“待技术评审”，并附上开发人员需要处理的检查清单。它不是已验证的上线成果。</p></section>{isProjectReady && !project.deliveryReview ? <p>当前项目没有新版专业评审记录，可以先下载方案供开发人员评审。</p> : null}</> : renderStage(activeStage, project, selectedPrototype, activePrototype, setActivePrototype, confirmedStages)}</>}
              {isProjectReady && activeStage === "docs" && deliveryTab === "review" ? <details className="expert-review"><summary>开发人员入口：技术检查与正式交付确认</summary><p className="data-boundary-note">以下内容由开发人员或技术负责人处理。普通用户可以直接下载上方方案包。</p><DeliveryReviewPanel project={project} onChange={updateDeliveryReview} /><button className="confirm-button" type="button" onClick={confirmStage} disabled={!canConfirmActiveStage}>确认正式交付基线</button>{canExport ? <button className="ghost-button" type="button" onClick={() => void exportMarkdownPackage()}>导出工程交付包</button> : null}</details> : null}
              {editingBrief && isProjectReady && activeStage === "brief" ? <section className="editor-card" aria-label="编辑项目说明"><div className="section-title"><h4>编辑项目说明</h4><span>LOCAL DRAFT</span></div><div className="editor-grid">{(["problem", "solution", "goal", "constraints"] as const).map((field) => <label key={field}><span>{field === "problem" ? "要解决的问题" : field === "solution" ? "解决方案假设" : field === "goal" ? "第一阶段目标" : "边界与原则"}</span><textarea value={project.brief[field]} onChange={(event) => updateBrief(field, event.target.value)} /></label>)}</div><div className="stage-action-buttons"><button className="ghost-button" type="button" onClick={() => { setEditingBrief(false); notify("项目说明修改已保存为本地草稿，请重新审计后继续。"); }}>完成编辑</button><button className="confirm-button" type="button" onClick={() => impactPending ? void reviseRequirements(true) : reAuditDraft()}>{impactPending ? "同步更新下游方案" : "重新审计修改"}</button></div></section> : null}
              {isProjectReady && activeStage === "docs" ? <div className="delivery-package-summary"><strong>当前交付包</strong><p>阶段与工程文档 · OpenAPI / JSON Schema · 数据字典与状态转换 · 验收 CSV · 实施清单 · 评审记录 · 校验脚本</p><p>{canExport ? "当前版本交付基线已确认，可以导出。" : project.readiness?.status !== "ready" ? "方案需要更新并重新审计，暂时无法确认交付。" : professionalBlockers.length ? `方案可先下载；${professionalBlockers.length} 项技术检查由开发人员在正式交付前处理。` : "请核对附件与评审记录，然后点击确认交付包。"}</p></div> : null}
              {isProjectReady && activeStage !== "docs" ? <div className="stage-actions"><div><span>当前阶段 {activeStageIndex + 1} / {stages.length}</span><strong>{confirmedStages.includes(activeStage) ? "本阶段已确认" : "查看方案内容"}</strong></div><div className="stage-action-buttons">{activeStage === "brief" ? <button className="ghost-button" type="button" onClick={() => setEditingBrief((current) => !current)}>{editingBrief ? "收起编辑" : "修改我的想法"}</button> : null}<button className="confirm-button" type="button" onClick={() => { setActiveStage("docs"); setDeliveryTab("review"); }}>查看并下载方案 →</button></div></div> : null}
            </section>
            <aside className="side-stack">
              <div className="side-card"><h4>项目健康度</h4><div className={`score-ring ${healthScore === null ? "is-empty" : ""}`}><strong>{healthScore ?? "—"}</strong><span>{healthScore === null ? "待审计" : "/100"}</span></div><p className="score-copy">{projectStatus === "idle" ? "生成真实项目包并完成审计后显示准入分数。" : projectStatus === "generating" ? `已完成 ${completedStageCount} / ${stages.length} 个生成阶段，当前批次仍在处理。` : projectStatus === "error" ? `已保留 ${completedStageCount} / ${stages.length} 个通过校验的生成阶段；当前没有可冒充健康度的准入分数。` : "根据开发准入审计结果计算，不等同于流程完成度。"}</p></div>
              <div className="side-card"><h4>项目状态</h4><div className="side-metric"><span>当前阶段</span><strong>{isProjectReady ? stages[activeStageIndex]?.label : projectStatus === "idle" ? "等待生成" : generationPhases[Math.min(generationStep, generationPhases.length - 1)]?.label ?? "生成中"}</strong></div><div className="side-metric"><span>{isProjectReady ? "已确认阶段" : "已完成生成阶段"}</span><strong>{isProjectReady ? confirmedStages.length : completedStageCount} / {stages.length}</strong></div><div className="side-metric"><span>可行性</span><strong>{isProjectReady ? project.tech.conclusion : completedStageCount >= 7 ? "技术批次已保存" : "待分析"}</strong></div></div>
              <div className="side-card"><h4>已记录的依据</h4><div className="source-list"><div className="source-item"><span className="source-icon">01</span><span>{isProjectReady ? "客户原始想法与本次输入" : "等待客户输入"}</span></div><div className="source-item"><span className="source-icon">02</span><span>{isProjectReady ? "模型响应（基于客户输入，待确认）" : "未生成"}</span></div><div className="source-item"><span className="source-icon">03</span><span>{isProjectReady ? "客户确认与本地修改记录" : "未生成"}</span></div></div></div>
            </aside>
          </div>
        </div>
      </main>
      {toast ? <div className="toast" role="status">{toast}</div> : null}
    </div>
  );
}

function renderEmptyStage() {
  return <div className="empty-stage"><span className="empty-stage-icon">01</span><h3>先输入一个真实想法</h3><p>这里会先拆解需求，再显示项目说明、目标用户、核心流程、MVP、原型、技术结论和完整工程文档。输入想法并点击生成后，系统会按阶段展示结果。</p><button className="inline-cta" type="button" onClick={() => document.getElementById("idea-input")?.focus()}>去输入想法 ↗</button></div>;
}

function ErrorStage({ message, issues, hasCheckpoint, onReset, onResume }: { message: string; issues: GenerationIssue[]; hasCheckpoint: boolean; onReset: () => void; onResume: () => void }) {
  return <div className="empty-stage error-stage"><span className="empty-stage-icon">!</span><h3>{hasCheckpoint ? "生成暂停，检查点已保留" : "没有生成项目包"}</h3><p>{message}</p>{issues.length > 0 ? <div className="error-issues"><strong>本批次校验详情</strong><ul>{issues.slice(0, 8).map((item) => { const path = "path" in item && typeof item.path === "string" ? item.path : "id" in item && typeof item.id === "string" ? item.id : "未命名检查项"; const detail = "message" in item && typeof item.message === "string" ? item.message : "detail" in item && typeof item.detail === "string" ? item.detail : "校验未通过，但服务端没有返回详细原因。"; const remediation = "remediation" in item && typeof item.remediation === "string" ? item.remediation : ""; return <li key={`${path}-${detail}`}><code>{path}</code>：{detail}{remediation ? <small>修订建议：{remediation}</small> : null}</li>; })}</ul></div> : null}<p className="data-boundary-note">{hasCheckpoint ? "已通过结构校验的批次仍保存在当前浏览器；再次继续会重新生成失败批次，不会把部分结果冒充为完整项目包。" : "为避免展示虚假数据，模型调用失败、未配置或返回内容不合格时，系统会保持空状态。"}</p><div className="error-stage-actions"><button className="inline-cta" type="button" onClick={hasCheckpoint ? onResume : () => document.getElementById("idea-input")?.focus()}>{hasCheckpoint ? "检查输入或继续生成 ↗" : "返回修改输入 ↗"}</button><button className="inline-cta inline-cta-secondary" type="button" onClick={onReset} title="清除当前生成结果和检查点，保留输入内容并重新开始">重新输入重新生成 ↗</button></div></div>;
}

function renderGeneratingStage(generationStep: number) {
  const currentPhase = generationPhases[Math.min(generationStep, generationPhases.length - 1)];
  return <div className="generating-stage"><div className="spinner" aria-hidden="true" /><h3>正在生成你的项目落地包</h3><p>{currentPhase ? `${currentPhase.label}：${currentPhase.message}` : "正在准备分析流程…"}</p><small>生成会在需求和产品范围完成后暂停，请确认方向后继续。</small></div>;
}

function listOrUnavailable(values: string[]) {
  return values.length > 0 ? values.join(" · ") : "模型未提供此项内容";
}

function renderDecompositionStage(project: Project) {
  const decomposition = project.decomposition;
  return <>
    <div className="report-top"><div><div className="eyebrow">01 · DISCOVER</div><h3>需求拆解</h3><p>先把客户原话拆成事实、目标、场景、输入、输出和待确认项，再进入产品与技术设计。</p></div><span className="report-status">模型输出 · 待确认</span></div>
    <div className="data-boundary-note">本阶段只把客户输入中的事实与模型推断分开呈现；“假设、建议、待确认”不是已经发生的业务事实。</div>
    <div className="section-title"><h4>需求目标</h4><span>REQUIREMENT GOAL</span></div><p className="one-liner">{decomposition.goal}</p>
    <div className="section-title"><h4>客户输入中明确提供的事实</h4><span>SOURCE FACTS</span></div><ul className="bullet-list">{decomposition.facts.map((item, index) => <li key={`fact-${index}`}>{item}</li>)}</ul>
    <div className="section-title"><h4>参与角色与证据</h4><span>ACTORS</span></div><div className="persona-grid">{decomposition.actors.map((actor, index) => <div className="persona-card" key={`actor-${index}-${actor.name}`}><h4>{actor.name}</h4><p>{actor.role}</p><p>{actor.needs}</p><span className="tag">依据：{actor.evidence}</span></div>)}</div>
    <div className="section-title"><h4>使用场景拆解</h4><span>USE CASES</span></div><div className="scenario-grid">{decomposition.scenarios.map((scenario, scenarioIndex) => <div className="scenario-card" key={`scenario-${scenarioIndex}-${scenario.id}`}><div className="feature-head"><div><span className="feature-id">{scenario.id}</span><h4>{scenario.title}</h4></div><span className="tag">待确认</span></div><p><strong>执行角色：</strong>{scenario.actor}</p><p><strong>触发：</strong>{scenario.trigger}</p><p><strong>前置：</strong>{scenario.precondition}</p><ol className="compact-list">{scenario.steps.map((step, index) => <li key={`scenario-${scenarioIndex}-step-${index}`}>{step}</li>)}</ol><p><strong>成功：</strong>{scenario.success}</p><p><strong>异常与人工接管：</strong>{scenario.exceptions.join("；")}</p></div>)}</div>
    <div className="section-title"><h4>输入、输出与边界</h4><span>INPUT · OUTPUT · SCOPE</span></div><div className="field-grid"><div className="field-box"><span>需要的输入</span><ul className="compact-list">{decomposition.inputs.map((item, index) => <li key={`input-${index}`}>{item}</li>)}</ul></div><div className="field-box"><span>用户可见输出</span><ul className="compact-list">{decomposition.outputs.map((item, index) => <li key={`output-${index}`}>{item}</li>)}</ul></div><div className="field-box"><span>待验证假设</span><ul className="compact-list">{decomposition.assumptions.map((item, index) => <li key={`assumption-${index}`}>{item}</li>)}</ul></div><div className="field-box"><span>约束条件</span><ul className="compact-list">{decomposition.constraints.map((item, index) => <li key={`constraint-${index}`}>{item}</li>)}</ul></div></div>
    <div className="section-title"><h4>开放问题</h4><span>OPEN QUESTIONS</span></div><ul className="bullet-list">{decomposition.openQuestions.map((item, index) => <li key={`question-${index}`}>{item}</li>)}</ul>
    <div className="section-title"><h4>可测试验收标准</h4><span>ACCEPTANCE CRITERIA</span></div><div className="acceptance-list">{decomposition.acceptanceCriteria.map((item, index) => <div className="acceptance-item" key={`acceptance-${index}-${item.id}`}><span>{item.id}</span><div><strong>{item.criterion}</strong><p>验证方式：{item.verification}</p></div></div>)}</div>
    <div className="section-title"><h4>范围外事项</h4><span>OUT OF SCOPE</span></div><ul className="bullet-list">{decomposition.outOfScope.map((item, index) => <li key={`out-of-scope-${index}`}>{item}</li>)}</ul>
  </>;
}

function renderUsersStage(project: Project) {
  const primaryUser = project.users.find((user) => user.primary) ?? project.users[0];
  return <>
    <div className="report-top"><div><div className="eyebrow">03 · WHO</div><h3>目标用户与待验证场景</h3><p>以下内容来自本次模型响应，不能替代客户访谈或现有业务数据。</p></div><span className="report-status">{project.users.length} 个用户角色</span></div>
    <div className="persona-grid">{project.users.map((user, userIndex) => <div className="persona-card" key={`user-${userIndex}-${user.actorId}`}><div className="feature-head"><div><h4>{user.name}</h4><p>{user.role}</p></div>{user.primary ? <span className="tag primary">PRIMARY</span> : null}</div><p style={{ marginTop: 12 }}>{user.description}</p><div className="tag-row">{user.tags.map((tag, index) => <span className="tag" key={`user-${userIndex}-tag-${index}`}>{tag}</span>)}</div><div className="user-detail-grid"><div><strong>核心任务</strong><ul className="compact-list">{user.jobs.map((item, index) => <li key={`user-${userIndex}-job-${index}`}>{item}</li>)}</ul></div><div><strong>当前痛点</strong><ul className="compact-list">{user.painPoints.map((item, index) => <li key={`user-${userIndex}-pain-${index}`}>{item}</li>)}</ul></div><div><strong>成功信号</strong><ul className="compact-list">{user.successSignals.map((item, index) => <li key={`user-${userIndex}-signal-${index}`}>{item}</li>)}</ul></div><div><strong>依据</strong><p>{user.evidence}</p></div></div></div>)}</div>
    <div className="section-title"><h4>主要用户任务摘要</h4><span>MODEL OUTPUT</span></div><p className="one-liner">{primaryUser?.description ?? "模型未返回可用的用户场景描述。"}</p><div className="field-grid"><div className="field-box"><span>主要用户要完成的任务</span><ul className="compact-list">{primaryUser?.jobs.map((item, index) => <li key={`primary-job-${index}`}>{item}</li>)}</ul></div><div className="field-box"><span>验证信号</span><ul className="compact-list">{primaryUser?.successSignals.map((item, index) => <li key={`primary-signal-${index}`}>{item}</li>)}</ul></div></div>
  </>;
}

function renderFlowStage(project: Project) {
  return <>
    <div className="report-top"><div><div className="eyebrow">03 · HOW</div><h3>核心使用流程</h3><p>以下流程由模型根据本次客户输入整理，需结合真实业务流程验证。</p></div><span className="report-status">{project.flow.length} 个模型步骤</span></div>
    <div className="flow-rail">{project.flow.map((step, stepIndex) => <div className="flow-step" key={`flow-${stepIndex}-${step.title}`}><div className="flow-marker"><span>{stepIndex + 1}</span></div><div className="flow-copy"><h4>{step.title}</h4><p>{step.description}</p><div className="flow-detail-grid"><div><strong>执行角色</strong><span>{step.actor}</span></div><div><strong>页面 ID</strong><span>{step.screenId}</span></div><div><strong>前置条件</strong><ul className="compact-list">{step.preconditions.map((item, index) => <li key={`flow-${stepIndex}-precondition-${index}`}>{item}</li>)}</ul></div><div><strong>输入</strong><ul className="compact-list">{step.inputs.map((item, index) => <li key={`flow-${stepIndex}-input-${index}`}>{item}</li>)}</ul></div><div><strong>系统动作</strong><ul className="compact-list">{step.systemActions.map((item, index) => <li key={`flow-${stepIndex}-action-${index}`}>{item}</li>)}</ul></div><div><strong>输出</strong><ul className="compact-list">{step.outputs.map((item, index) => <li key={`flow-${stepIndex}-output-${index}`}>{item}</li>)}</ul></div><div className="flow-exception"><strong>异常 / 恢复</strong><ul className="compact-list">{step.exceptions.map((item, index) => <li key={`flow-${stepIndex}-exception-${index}`}>{item}</li>)}</ul></div></div></div></div>)}</div>
    <div className="section-title"><h4>系统规则</h4><span>DESIGN GUARDRAILS</span></div><ul className="bullet-list"><li>在关键决策点停下来让客户确认，不把不确定性自动变成代码。</li><li>模型输出只能作为待确认建议，不能替代用户访谈、日志或业务资料。</li><li>复杂任务拆成可观察的阶段，允许修改后从中间节点恢复。</li></ul>
  </>;
}

function renderMvpStage(project: Project) {
  const p0Count = project.features.filter((feature) => feature.priority === "P0").length;
  const p1Count = project.features.filter((feature) => feature.priority === "P1").length;
  const p2Count = project.features.filter((feature) => feature.priority === "P2").length;
  return <>
    <div className="report-top"><div><div className="eyebrow">04 · SCOPE</div><h3>MVP 功能清单</h3><p>功能来自模型响应，优先级是建议值，必须由客户确认。</p></div><span className="report-status">{project.features.length} 项 · P0 {p0Count} · P1 {p1Count} · P2 {p2Count}</span></div>
    <div className="feature-grid">{project.features.map((feature, featureIndex) => <div className="feature-card" key={`feature-${featureIndex}-${feature.id}`}><div className="feature-head"><div><span className="feature-id">{feature.id}</span><h4>{feature.title}</h4></div><span className={`priority ${feature.priority === "P0" ? "p0" : feature.priority === "P1" ? "p1" : "p2"}`}>{feature.priority}</span></div><p>{feature.description}</p><p><strong>用户故事：</strong>{feature.userStory}</p><div className="feature-detail-grid"><div><strong>前置条件</strong><ul className="compact-list">{feature.preconditions.map((item, index) => <li key={`feature-${featureIndex}-precondition-${index}`}>{item}</li>)}</ul></div><div><strong>用户价值</strong><p>{feature.value}</p></div><div><strong>业务规则</strong><ul className="compact-list">{feature.businessRules.map((item, index) => <li key={`feature-${featureIndex}-rule-${index}`}>{item}</li>)}</ul></div><div><strong>边界情况</strong><ul className="compact-list">{feature.edgeCases.map((item, index) => <li key={`feature-${featureIndex}-edge-${index}`}>{item}</li>)}</ul></div><div><strong>功能验收</strong><ul className="compact-list">{feature.acceptanceCriteria.map((item, index) => <li key={`feature-${featureIndex}-acceptance-${index}`}>{item}</li>)}</ul></div><div><strong>依赖</strong><ul className="compact-list">{feature.dependencies.map((item, index) => <li key={`feature-${featureIndex}-dependency-${index}`}>{item}</li>)}</ul></div></div></div>)}</div>
    <div className="section-title"><h4>范围外事项</h4><span>NOT CONFIRMED</span></div><p className="doc-note">客户尚未明确提供范围外清单，系统不把默认安全边界展示为客户已经做出的决定。</p>
  </>;
}

function renderPrototypeStage(project: Project, selectedPrototype: Project["prototype"][number], activePrototype: string, setActivePrototype: (id: string) => void, confirmedStages: StageId[]) {
  const firstScreen = project.prototype[0];
  const secondScreen = project.prototype[1];
  const thirdScreen = project.prototype[2];
  const isOverview = selectedPrototype.id === firstScreen?.id;
  const isBrief = selectedPrototype.id === secondScreen?.id;
  const nextScreen = isOverview ? secondScreen : isBrief ? thirdScreen : firstScreen;
  return <><div className="report-top"><div><div className="eyebrow">05 · EXPERIENCE</div><h3>可点击原型预览</h3><p>原型内容来自模型响应，是体验草图，不代表已经上线的真实产品。</p></div><span className="report-status">{project.prototype.length} 个屏幕</span></div><div className="prototype-layout"><div className="proto-nav"><p className="proto-nav-label">Screens</p>{project.prototype.map((screen) => <button className={`proto-screen-button ${activePrototype === screen.id ? "is-selected" : ""}`} key={screen.id} type="button" onClick={() => setActivePrototype(screen.id)}><span className="proto-screen-dot" />{screen.label}</button>)}</div><div className="proto-browser"><div className="browser-frame"><div className="browser-bar"><i /><i /><i /><span className="browser-address">原型屏幕 · {selectedPrototype.id}</span></div><div className="mock-app"><div className="mock-app-top"><strong>客户项目原型</strong><span className="mock-avatar">预览</span></div><h4 className="mock-title">{selectedPrototype.title}</h4><p className="mock-subtitle">{selectedPrototype.description}</p>{isOverview ? <><div className="mock-stats"><div className="mock-stat"><span>模型评估分数</span><strong>{project.tech.score}</strong></div><div className="mock-stat"><span>已确认阶段</span><strong>{confirmedStages.length}/{stages.length}</strong></div><div className="mock-stat"><span>待确认阶段</span><strong>{Math.max(stages.length - confirmedStages.length, 0)}</strong></div></div><div className="mock-card"><div className="mock-card-head"><strong>真实工作流状态</strong><span>基于当前会话</span></div>{(["brief", "users", "tech"] as StageId[]).map((stage) => <div className="mock-bar-row" key={stage}><div className="mock-bar"><b style={{ width: `${confirmedStages.includes(stage) ? 100 : 0}%` }} /></div><small>{stage === "brief" ? "项目说明" : stage === "users" ? "目标用户" : "技术评估"}</small></div>)}<button className="mock-action" type="button" onClick={() => nextScreen && setActivePrototype(nextScreen.id)} disabled={!nextScreen}>{selectedPrototype.cta}</button></div></> : isBrief ? <><div className="mock-card"><div className="mock-card-head"><strong>一页项目说明</strong><span>模型输出 · 待确认</span></div><div className="mock-table"><div className="mock-table-row"><span>问题</span><span>目标用户</span><span>确认状态</span></div><div className="mock-table-row"><span>{project.brief.problem}</span><span>{project.users[0]?.name ?? "未提供"}</span><span>{confirmedStages.includes("brief") ? "已确认" : "待确认"}</span></div><div className="mock-table-row"><span>{project.brief.solution}</span><span>{project.users[1]?.name ?? "未提供"}</span><span>{confirmedStages.includes("brief") ? "已确认" : "待确认"}</span></div></div><button className="mock-action" type="button" onClick={() => nextScreen && setActivePrototype(nextScreen.id)} disabled={!nextScreen}>{selectedPrototype.cta}</button></div></> : <><div className="mock-card"><div className="mock-card-head"><strong>功能任务预览</strong><span>模型输出 · 待确认</span></div><div className="mock-table">{project.features.slice(0, 3).map((feature) => <div className="mock-table-row" key={feature.id}><span>{feature.title}</span><span>{feature.id}</span><span>{confirmedStages.includes("mvp") ? "已确认" : "待确认"}</span></div>)}</div><button className="mock-action" type="button" onClick={() => firstScreen && setActivePrototype(firstScreen.id)} disabled={!firstScreen}>返回第一个屏幕</button></div></>}</div></div></div></div></>;
}

function renderTechStage(project: Project) {
  return <>
    <div className="report-top"><div><div className="eyebrow">06 · FEASIBILITY</div><h3>技术可行性结论</h3><p>这是模型基于客户输入的技术建议，不是已经验证的系统事实。</p></div><span className="report-status">模型评估分数 {project.tech.score}%</span></div>
    <div className="feasibility-banner"><div><strong>{project.tech.conclusion}</strong><p>{project.tech.summary}</p></div><span className="feasibility-score">{project.tech.score}%</span></div><div className="section-title"><h4>推荐系统分层</h4><span>MODEL OUTPUT</span></div><div className="arch-grid">{project.tech.architecture.map((item, index) => <div className={`arch-card ${item.primary ? "is-primary" : ""}`} key={`architecture-${index}-${item.title}`}><strong>{item.title}</strong><span>{item.description}</span></div>)}</div>
    <div className="section-title"><h4>技术决策摘要</h4><span>TO VERIFY</span></div><div className="tech-decision"><div className="decision-box"><h4>推荐技术栈</h4><p>{listOrUnavailable(project.tech.stack)}</p></div><div className="decision-box"><h4>主要风险</h4><ul className="compact-list">{project.tech.risks.map((item, index) => <li key={`risk-${index}`}>{item}</li>)}</ul></div><div className="decision-box"><h4>技术假设</h4><ul className="compact-list">{project.tech.assumptions.map((item, index) => <li key={`tech-assumption-${index}`}>{item}</li>)}</ul></div><div className="decision-box"><h4>验证计划</h4><ol className="numbered-list">{project.tech.verificationPlan.map((item, index) => <li key={`verification-${index}`}>{item}</li>)}</ol></div><div className="decision-box"><h4>运行注意事项</h4><ul className="compact-list">{project.tech.operationalNotes.map((item, index) => <li key={`operational-note-${index}`}>{item}</li>)}</ul></div></div>
  </>;
}

function renderReadinessAudit(project: Project) {
  const readiness = project.readiness;
  if (!readiness) return <div className="readiness-card readiness-missing"><div><span className="eyebrow">方案检查状态</span><h4>文档已保存，整体审计尚未完成</h4><p>可以继续最后一步审计；文档已生成完整时，也可以先下载待审计草稿交给开发人员。无需从头生成，当前内容仍不能视为已验证的开发基线。</p></div></div>;
  const statusLabel = readiness.status === "ready" ? (readiness.issues.length > 0 ? "结构通过 · 待确认" : "自动检查通过") : readiness.status === "blocked" ? "存在阻断项" : "需要修订";
  return <div className={`readiness-card readiness-${readiness.status}`}><div className="readiness-card-head"><div><span className="eyebrow">DEVELOPMENT GATE</span><h4>开发准入审查</h4><p>{readiness.summary}</p></div><div className="readiness-score"><strong>{readiness.score}</strong><span>/{readiness.threshold}</span><b>{statusLabel}</b></div></div><div className="readiness-stage-grid">{readiness.stages.map((stage) => <div className={`readiness-stage readiness-stage-${stage.status}`} key={stage.id}><div><strong>{stage.label}</strong><span>{stage.score} 分</span></div><small>{stage.checks.filter((check) => check.status === "fail").length > 0 ? "需修订" : stage.checks.filter((check) => check.status === "warning").length > 0 ? "有警告" : "通过"}</small></div>)}</div>{readiness.issues.length > 0 ? <div className="readiness-issues"><h5>{readiness.status === "ready" ? "待确认项" : "待处理问题"}</h5>{readiness.issues.map((issue) => <article key={issue.id}><strong>{issue.id} · {issue.label}</strong><p>{issue.detail}</p><small>修订建议：{issue.remediation}</small></article>)}</div> : <p className="readiness-clear">未发现结构断链、重复 ID、状态死链或测试追踪阻断项。</p>}</div>;
}

function EngineeringDocsBrowser({ project }: { project: Project }) {
  const [query, setQuery] = useState("");
  const engineering = project.engineering;
  const entries = [
    ...engineering.documents.map((item, index) => ({ id: item.id, title: item.title, target: `document-${index}`, kind: "文档" })),
    ...engineering.apiContracts.map((item, index) => ({ id: item.id, title: `${item.method} ${item.path} · ${item.purpose}`, target: `api-${index}`, kind: "接口" })),
    ...engineering.dataEntities.map((item, index) => ({ id: item.name, title: item.purpose, target: `entity-${index}`, kind: "数据实体" })),
    ...engineering.testing.cases.map((item, index) => ({ id: item.id, title: item.title, target: `test-${index}`, kind: "验收用例" })),
    ...engineering.tasks.map((item, index) => ({ id: item.id, title: item.title, target: `task-${index}`, kind: "实施任务" })),
  ];
  const matches = entries.filter((item) => `${item.id} ${item.title} ${item.kind}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <><div className="document-search"><label htmlFor="document-search">定位工程内容</label><input id="document-search" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索 ID、标题、接口路径或实体名称" />{query.trim() ? <div className="document-search-results"><p role="status">找到 {matches.length} 项内容</p>{matches.map((item) => <a key={item.target} href={`#engineering-${item.target}`}><span>{item.kind} · {item.id}</span>{item.title}</a>)}</div> : null}</div>{renderEngineeringDocsStage(project)}</>;
}

function renderEngineeringDocsStage(project: Project) {
  const engineering = project.engineering;
  const markdownFileCount = 28 + project.features.length + engineering.documents.length + engineering.architectureDecisions.length + engineering.apiContracts.length + engineering.dataEntities.length + engineering.stateModels.length + engineering.testing.cases.length + engineering.tasks.length;
  return <>
    <div className="report-top"><div><div className="eyebrow">08 · DELIVERY</div><h3>标准软件工程文档包</h3><p>以下是开发前工程基线，文档必须经过产品、研发、测试和运维评审后才能进入实现。</p></div><span className="report-status">{engineering.documents.length} 份正式文档 · {markdownFileCount} 个交付文件</span></div>
    <nav className="engineering-directory" aria-label="工程文档目录">{["文档注册表", "代码仓库与架构决策记录（ADR）", "前后端模块设计", "API 接口契约", "数据模型与生命周期", "状态模型与非功能需求", "AI 方案与安全控制", "测试计划与 AI 评估", "部署、运维与故障响应", "实施任务与依赖", "需求追踪矩阵"].map((label, index) => <a key={label} href={`#engineering-section-${index}`}>{label}</a>)}</nav>
    {renderReadinessAudit(project)}
    <div className="data-boundary-note">内容来自客户本次输入和模型设计建议；版本、责任角色、技术选型、接口字段、容量指标和上线门槛均不是已发生事实，必须在评审会上确认并形成版本记录。</div>
    <div id="engineering-section-0" className="section-title engineering-section"><h4>文档注册表</h4><span>DOCUMENT REGISTER</span></div>
    <div className="formal-doc-list">{engineering.documents.map((doc, docIndex) => <article id={`engineering-document-${docIndex}`} className={`formal-doc ${doc.status === "draft" ? "is-highlight" : ""}`} key={`document-${docIndex}-${doc.id}`}>
      <div className="formal-doc-head"><div><span className="feature-id">{doc.id}</span><h4>{doc.title}</h4></div><div className="formal-doc-meta"><span>{doc.type}</span><span>v{doc.version}</span><span>{doc.status === "draft" ? "草案" : "待确认"}</span></div></div>
      <div className="formal-doc-definition"><p><b>适用读者：</b>{doc.audience}</p><p><b>文档目的：</b>{doc.purpose}</p><p><b>输入：</b>{doc.inputs.join("；")}</p><p><b>输出：</b>{doc.outputs.join("；")}</p></div>
      <div className="formal-doc-sections">{doc.sections.map((section, sectionIndex) => <div className="formal-doc-section" key={`section-${sectionIndex}-${section.heading}`}><h5>{section.heading}</h5><p>{section.content}</p><ul className="compact-list">{section.checklist.map((item, index) => <li key={`checklist-${sectionIndex}-${index}`}>{item}</li>)}</ul></div>)}</div>
      <div className="formal-doc-acceptance"><b>完成条件：</b>{doc.acceptance.join("；")}</div>
    </article>)}</div>

    <div id="engineering-section-1" className="section-title engineering-section"><h4>代码仓库与架构决策记录（ADR）</h4><span>REPOSITORY · ADR</span></div>
    <div className="engineering-columns"><div className="engineering-panel"><h4>建议目录与职责</h4><ul className="code-list">{engineering.directory.map((item, index) => <li key={`directory-${index}`}>{item}</li>)}</ul></div><div className="adr-list">{engineering.architectureDecisions.map((item, index) => <article className="adr-card" key={`adr-${index}-${item.id}`}><div className="formal-doc-head"><div><span className="feature-id">{item.id}</span><h4>{item.title}</h4></div><span className="tag">{item.status === "accepted" ? "已接受" : item.status === "proposed" ? "提案" : "待确认"}</span></div><p><b>背景：</b>{item.context}</p><p><b>决策：</b>{item.decision}</p><p><b>备选方案：</b>{item.alternatives.join("；")}</p><p><b>影响：</b>{item.consequences.join("；")}</p></article>)}</div></div>

    <div id="engineering-section-2" className="section-title engineering-section"><h4>前后端模块设计</h4><span>MODULE CONTRACTS</span></div>
    <div className="engineering-columns"><div><h4 className="subsection-label">前端模块</h4><div className="module-list">{engineering.frontend.map((item, index) => <article className="module-card" key={`frontend-module-${index}-${item.id}`}><div className="formal-doc-head"><div><span className="feature-id">{item.id}</span><h4>{item.name}</h4></div></div><p><b>职责：</b>{item.responsibility}</p><p><b>接口：</b>{item.interfaces.join("；")}</p><p><b>依赖：</b>{item.dependencies.join("；")}</p><p><b>数据流：</b>{item.dataFlow.join("；")}</p><p><b>失败处理：</b>{item.failureHandling}</p><p><b>测试策略：</b>{item.testStrategy}</p></article>)}</div></div><div><h4 className="subsection-label">后端模块</h4><div className="module-list">{engineering.backend.map((item, index) => <article className="module-card" key={`backend-module-${index}-${item.id}`}><div className="formal-doc-head"><div><span className="feature-id">{item.id}</span><h4>{item.name}</h4></div></div><p><b>职责：</b>{item.responsibility}</p><p><b>接口：</b>{item.interfaces.join("；")}</p><p><b>依赖：</b>{item.dependencies.join("；")}</p><p><b>数据流：</b>{item.dataFlow.join("；")}</p><p><b>失败处理：</b>{item.failureHandling}</p><p><b>测试策略：</b>{item.testStrategy}</p></article>)}</div></div></div>

    <div id="engineering-section-3" className="section-title engineering-section"><h4>API 接口契约</h4><span>{engineering.apiContracts.length} CONTRACTS</span></div>
    <div className="api-contract-list">{engineering.apiContracts.map((api, apiIndex) => <article id={`engineering-api-${apiIndex}`} className="api-contract" key={`api-${apiIndex}-${api.id}`}><div className="api-contract-head"><span className="api-method">{api.method}</span><code>{api.path}</code><strong>{api.id} · {api.purpose}</strong></div><p className="api-auth"><b>认证/权限：</b>{api.auth}</p><div className="api-schema-columns"><div><h5>请求：{api.request.contentType}</h5><div className="schema-field-list">{api.request.fields.map((field, index) => <div className="schema-field" key={`api-${apiIndex}-request-${index}-${field.name}`}><code>{field.name}</code><span>{field.type} · {field.required ? "必填" : "可选"}</span><p>{field.description}（建议示例：{field.example}）</p></div>)}</div></div><div><h5>响应：{api.response.successStatus} · {api.response.contentType}</h5><div className="schema-field-list">{api.response.fields.map((field, index) => <div className="schema-field" key={`api-${apiIndex}-response-${index}-${field.name}`}><code>{field.name}</code><span>{field.type} · {field.required ? "必返" : "可选"}</span><p>{field.description}（建议示例：{field.example}）</p></div>)}</div></div></div><div className="api-error-list"><p><b>错误响应：</b>{api.errors.map((error) => `${error.code}：${error.when} → ${error.response}`).join("；")}</p><p><b>幂等：</b>{api.idempotency} <b>超时：</b>{api.timeout}</p><p><b>重试：</b>{api.retryPolicy} <b>限流：</b>{api.rateLimit}</p><p><b>请求示例：</b><code>{api.requestExample}</code></p><p><b>响应示例：</b><code>{api.responseExample}</code></p><p><b>副作用：</b>{api.sideEffects}</p></div></article>)}</div>

    <div id="engineering-section-4" className="section-title engineering-section"><h4>数据模型与生命周期</h4><span>{engineering.dataEntities.length} ENTITIES</span></div>
    <div className="entity-list">{engineering.dataEntities.map((entity, entityIndex) => <article id={`engineering-entity-${entityIndex}`} className="entity-card" key={`entity-${entityIndex}-${entity.name}`}><div className="formal-doc-head"><div><h4>{entity.name}</h4><p>{entity.purpose}</p></div><span className="tag">主键：{entity.primaryKey}</span></div><div className="entity-fields">{entity.fields.map((field, index) => <div className="schema-field" key={`entity-${entityIndex}-field-${index}-${field.name}`}><code>{field.name}</code><span>{field.type} · {field.required ? "必填" : "可选"}</span><p>{field.description}；来源：{field.source}</p></div>)}</div><p><b>索引：</b>{entity.indexes.join("；")}</p><p><b>关系：</b>{entity.relationships.join("；")}</p><p><b>约束：</b>{entity.constraints.join("；")}</p><p><b>生命周期：</b>{entity.lifecycle.join("；")}</p><p><b>留存/删除：</b>{entity.retention}</p></article>)}</div>

    <div id="engineering-section-5" className="section-title engineering-section"><h4>状态模型与非功能需求</h4><span>STATE · NFR</span></div>
    <div className="engineering-columns"><div><h4 className="subsection-label">状态机</h4>{engineering.stateModels.map((model, modelIndex) => <article className="state-card" key={`state-model-${modelIndex}-${model.id}`}><div className="formal-doc-head"><h4>{model.name}</h4><span className="feature-id">{model.id}</span></div><p><b>初始状态：</b>{model.initialState} <b>终止状态：</b>{model.terminalStates.join("、")}</p><p><b>状态：</b>{model.states.join(" → ")}</p>{model.transitions.map((transition, index) => <p className="transition-row" key={`transition-${modelIndex}-${index}-${transition.from}-${transition.event}-${transition.to}`}><code>{transition.from}</code> —{transition.event}→ <code>{transition.to}</code>；条件：{transition.guard}；副作用：{transition.sideEffect}</p>)}</article>)}</div><div><h4 className="subsection-label">非功能需求（NFR）</h4><div className="nfr-list">{engineering.nonFunctionalRequirements.map((item, index) => <article className="nfr-card" key={`nfr-${index}-${item.id}`}><span className="feature-id">{item.id} · {item.category}</span><p><b>要求：</b>{item.requirement}</p><p><b>目标：</b>{item.target}</p><p><b>验证：</b>{item.verification}</p></article>)}</div></div></div>

    <div id="engineering-section-6" className="section-title engineering-section"><h4>AI 方案与安全控制</h4><span>AI · SECURITY</span></div>
    <div className="engineering-columns"><div className="engineering-panel"><h4>AI 方案</h4><ol className="numbered-list">{engineering.aiPlan.map((item, index) => <li key={`ai-plan-${index}`}>{item}</li>)}</ol></div><div><h4 className="subsection-label">安全控制</h4><div className="security-list">{engineering.security.map((item, index) => <article className="security-card" key={`security-${index}-${item.id}`}><span className="feature-id">{item.id} · {item.area}</span><p>{item.control}</p><small>验证：{item.verification}</small></article>)}</div></div></div>

    <div id="engineering-section-7" className="section-title engineering-section"><h4>测试计划与 AI 评估</h4><span>TEST PLAN · QUALITY GATE</span></div>
    <div className="field-grid"><div className="field-box"><span>测试策略</span><p>{engineering.testing.strategy}</p></div><div className="field-box"><span>测试层级</span><ul className="compact-list">{engineering.testing.levels.map((item, index) => <li key={`test-level-${index}`}>{item}</li>)}</ul></div><div className="field-box"><span>进入条件</span><ul className="compact-list">{engineering.testing.entryCriteria.map((item, index) => <li key={`test-entry-${index}`}>{item}</li>)}</ul></div><div className="field-box"><span>退出条件</span><ul className="compact-list">{engineering.testing.exitCriteria.map((item, index) => <li key={`test-exit-${index}`}>{item}</li>)}</ul></div></div><div className="test-case-list">{engineering.testing.cases.map((testCase, index) => <article id={`engineering-test-${index}`} className="test-case" key={`test-case-${index}-${testCase.id}`}><div className="formal-doc-head"><div><span className="feature-id">{testCase.id}</span><h4>{testCase.title}</h4></div><span className={`priority ${testCase.priority.toLowerCase()}`}>{testCase.type} · {testCase.priority}</span></div><p><b>前置：</b>{testCase.preconditions.join("；")}</p><p><b>步骤：</b>{testCase.steps.join(" → ")}</p><p><b>测试数据：</b>{testCase.testData.join("；")}</p><p><b>预期：</b>{testCase.expected}</p><p><b>预期证据：</b>{testCase.expectedEvidence}</p><p><b>清理：</b>{testCase.cleanup}</p><p><b>自动化：</b>{testCase.automation}</p></article>)}</div><div className="field-box evaluation-box"><span>AI 评估与回归规则</span><ul className="compact-list">{engineering.testing.evaluation.map((item, index) => <li key={`evaluation-${index}`}>{item}</li>)}</ul></div>

    <div id="engineering-section-8" className="section-title engineering-section"><h4>部署、运维与故障响应</h4><span>RELEASE · OPERATIONS</span></div>
    <div className="environment-list">{engineering.deployment.environments.map((environment, index) => <article className="environment-card" key={`environment-${index}-${environment.name}`}><div className="formal-doc-head"><h4>{environment.name}</h4><span className="tag">{environment.purpose}</span></div><p><b>配置：</b>{environment.config.join("；")}</p><p><b>依赖：</b>{environment.dependencies.join("；")}</p><p><b>数据策略：</b>{environment.dataPolicy}</p></article>)}</div><div className="operations-grid"><div className="field-box"><span>配置与发布流水线</span><ul className="compact-list">{[...engineering.deployment.configuration, ...engineering.deployment.pipeline].map((item, index) => <li key={`pipeline-${index}`}>{item}</li>)}</ul></div><div className="field-box"><span>可观测性</span><ul className="compact-list">{engineering.deployment.observability.map((item, index) => <li key={`observability-${index}`}>{item}</li>)}</ul></div><div className="field-box"><span>回滚与数据恢复</span><ul className="compact-list">{[...engineering.deployment.rollback, ...engineering.deployment.backupAndRecovery].map((item, index) => <li key={`recovery-${index}`}>{item}</li>)}</ul></div><div className="field-box"><span>事故响应</span><ul className="compact-list">{engineering.deployment.incidentResponse.map((item, index) => <li key={`incident-${index}`}>{item}</li>)}</ul></div></div>

    <div id="engineering-section-9" className="section-title engineering-section"><h4>实施任务与依赖</h4><span>{engineering.tasks.length} TASKS</span></div><div className="task-list">{engineering.tasks.map((task, taskIndex) => <article id={`engineering-task-${taskIndex}`} className="task-item" key={`task-${taskIndex}-${task.id}`}><div><div className="formal-doc-head"><div><span className="feature-id">{task.id}</span><h4>{task.title}</h4></div><span className={`priority ${task.priority.toLowerCase()}`}>{task.type} · {task.priority}</span></div><p><b>负责角色：</b>{task.assigneeRole} <b>工作量：</b>{task.estimate}</p><p>{task.description}</p></div><div><p><strong>交付物：</strong>{task.deliverable}</p><p><strong>依赖：</strong>{listOrUnavailable(task.dependsOn)}</p><p><strong>验收：</strong></p><ul className="compact-list">{task.acceptance.map((item, index) => <li key={`task-${taskIndex}-acceptance-${index}`}>{item}</li>)}</ul><p><strong>完成定义：</strong></p><ul className="compact-list">{task.definitionOfDone.map((item, index) => <li key={`task-${taskIndex}-done-${index}`}>{item}</li>)}</ul></div></article>)}</div>

    <div id="engineering-section-10" className="section-title engineering-section"><h4>需求追踪矩阵</h4><span>{engineering.traceability.length} LINKS</span></div><div className="traceability-list">{engineering.traceability.map((trace, index) => <article className="traceability-item" key={`${trace.requirementId}-${trace.featureId}-${index}`}><span>{trace.requirementId}</span><span>{trace.featureId}</span><span>{trace.screenId}</span><span>{trace.apiId}</span><span>{trace.entityName}</span><span>{trace.taskId}</span><span>{trace.status === "covered" ? "已覆盖" : "待确认"}</span><p>测试：{trace.testIds.join("、")}。{trace.note}</p></article>)}</div>
  </>;
}

function renderBriefStage(project: Project) {
  return <><div className="report-top"><div><div className="eyebrow">01 · WHAT & WHY</div><h3>{project.title}</h3><p>本页内容来自客户输入和模型响应，作为待确认的决策草案。</p></div><span className="report-status">模型输出 · 待确认</span></div><p className="one-liner">{project.oneLiner}</p><div className="section-title"><h4>一页项目说明</h4><span>MODEL OUTPUT</span></div><div className="field-grid"><div className="field-box"><span>要解决的问题</span><p>{project.brief.problem}</p></div><div className="field-box"><span>解决方案假设</span><p>{project.brief.solution}</p></div><div className="field-box"><span>第一阶段目标</span><p>{project.brief.goal}</p></div><div className="field-box"><span>边界与原则</span><p>{project.brief.constraints}</p></div></div><div className="section-title"><h4>系统验收规则</h4><span>NOT PROJECT FACTS</span></div><ul className="bullet-list"><li>目标、用户、问题和价值主张需要由项目相关方确认。</li><li>任何关键假设都必须标记，不能把模型推断当作已验证事实。</li><li>确认后的内容才可以作为 PRD、原型和技术评估的输入。</li></ul></>;
}

function renderStage(stage: StageId, project: Project, selectedPrototype: Project["prototype"][number], activePrototype: string, setActivePrototype: (id: string) => void, confirmedStages: StageId[]) {
  if (stage === "decompose") return renderDecompositionStage(project);
  if (stage === "users") return renderUsersStage(project);
  if (stage === "flow") return renderFlowStage(project);
  if (stage === "mvp") return renderMvpStage(project);
  if (stage === "prototype") return renderPrototypeStage(project, selectedPrototype, activePrototype, setActivePrototype, confirmedStages);
  if (stage === "tech") return renderTechStage(project);
  if (stage === "docs") return <EngineeringDocsBrowser project={project} />;
  return renderBriefStage(project);

}
