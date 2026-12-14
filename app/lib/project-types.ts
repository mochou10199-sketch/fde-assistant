import type { DeliveryReview } from "./delivery-review";
export type RequirementActor = {
  id: string;
  name: string;
  role: string;
  needs: string;
  evidence: string;
};

export type RequirementScenario = {
  id: string;
  title: string;
  actorId: string;
  actor: string;
  trigger: string;
  precondition: string;
  steps: string[];
  success: string;
  exceptions: string[];
};

export type RequirementAcceptance = {
  id: string;
  criterion: string;
  verification: string;
};

export type RequirementDecomposition = {
  facts: string[];
  goal: string;
  actors: RequirementActor[];
  scenarios: RequirementScenario[];
  inputs: string[];
  outputs: string[];
  assumptions: string[];
  constraints: string[];
  openQuestions: string[];
  acceptanceCriteria: RequirementAcceptance[];
  outOfScope: string[];
};

export type EngineeringDocument = {
  id: string;
  title: string;
  type: string;
  version: string;
  audience: string;
  purpose: string;
  inputs: string[];
  outputs: string[];
  sections: Array<{ heading: string; content: string; checklist: string[]; references: string[] }>;
  acceptance: string[];
  status: "draft" | "to_confirm";
};

export type EngineeringArchitectureDecision = {
  id: string;
  title: string;
  status: "proposed" | "accepted" | "to_confirm";
  context: string;
  decision: string;
  alternatives: string[];
  consequences: string[];
};

export type EngineeringModule = {
  id: string;
  name: string;
  responsibility: string;
  interfaces: string[];
  dependencies: string[];
  failureHandling: string;
  dataFlow: string[];
  testStrategy: string;
};

export type EngineeringApiField = {
  name: string;
  type: string;
  required: boolean;
  description: string;
  example: string;
};

export type EngineeringApiError = {
  code: string;
  when: string;
  response: string;
};

export type EngineeringApiContract = {
  id: string;
  method: string;
  path: string;
  purpose: string;
  auth: string;
  request: { contentType: string; fields: EngineeringApiField[] };
  response: { successStatus: string; contentType: string; fields: EngineeringApiField[] };
  errors: EngineeringApiError[];
  idempotency: string;
  timeout: string;
  retryPolicy: string;
  rateLimit: string;
  requestExample: string;
  responseExample: string;
  sideEffects: string;
};

export type EngineeringDataField = {
  name: string;
  type: string;
  required: boolean;
  description: string;
  source: string;
};

export type EngineeringDataEntity = {
  name: string;
  purpose: string;
  primaryKey: string;
  fields: EngineeringDataField[];
  indexes: string[];
  relationships: string[];
  constraints: string[];
  lifecycle: string[];
  retention: string;
};

export type EngineeringStateTransition = {
  from: string;
  event: string;
  to: string;
  guard: string;
  sideEffect: string;
};

export type EngineeringStateModel = {
  id: string;
  name: string;
  initialState: string;
  states: string[];
  terminalStates: string[];
  transitions: EngineeringStateTransition[];
};

export type EngineeringNonFunctionalRequirement = {
  id: string;
  category: string;
  requirement: string;
  target: string;
  verification: string;
};

export type EngineeringSecurityControl = {
  id: string;
  area: string;
  control: string;
  verification: string;
};

export type EngineeringTestCase = {
  id: string;
  title: string;
  type: string;
  priority: "P0" | "P1" | "P2";
  preconditions: string[];
  steps: string[];
  expected: string;
  expectedEvidence: string;
  testData: string[];
  cleanup: string;
  automation: string;
};

export type EngineeringDeploymentEnvironment = {
  name: string;
  purpose: string;
  config: string[];
  dependencies: string[];
  dataPolicy: string;
};

export type EngineeringDeploymentPlan = {
  environments: EngineeringDeploymentEnvironment[];
  configuration: string[];
  pipeline: string[];
  observability: string[];
  rollback: string[];
  backupAndRecovery: string[];
  incidentResponse: string[];
};

export type EngineeringTask = {
  id: string;
  title: string;
  type: string;
  priority: "P0" | "P1" | "P2";
  assigneeRole: string;
  estimate: string;
  description: string;
  dependsOn: string[];
  deliverable: string;
  acceptance: string[];
  definitionOfDone: string[];
};

export type EngineeringTraceability = {
  requirementId: string;
  featureId: string;
  screenId: string;
  apiId: string;
  entityName: string;
  testIds: string[];
  taskId: string;
  status: "covered" | "to_confirm";
  note: string;
};

export type EngineeringDesign = {
  documents: EngineeringDocument[];
  directory: string[];
  architectureDecisions: EngineeringArchitectureDecision[];
  frontend: EngineeringModule[];
  backend: EngineeringModule[];
  apiContracts: EngineeringApiContract[];
  dataEntities: EngineeringDataEntity[];
  stateModels: EngineeringStateModel[];
  nonFunctionalRequirements: EngineeringNonFunctionalRequirement[];
  aiPlan: string[];
  security: EngineeringSecurityControl[];
  testing: { strategy: string; levels: string[]; entryCriteria: string[]; exitCriteria: string[]; cases: EngineeringTestCase[]; evaluation: string[] };
  deployment: EngineeringDeploymentPlan;
  tasks: EngineeringTask[];
  traceability: EngineeringTraceability[];
};

export type ReadinessCheckStatus = "pass" | "warning" | "fail";

export type ReadinessCheck = {
  id: string;
  label: string;
  status: ReadinessCheckStatus;
  detail: string;
  evidence: string;
  remediation: string;
};

export type ReadinessStage = {
  id: string;
  label: string;
  score: number;
  status: ReadinessCheckStatus;
  checks: ReadinessCheck[];
};

export type DevelopmentReadiness = {
  score: number;
  threshold: number;
  status: "ready" | "needs_revision" | "blocked";
  summary: string;
  revisionCount: number;
  auditedAt: string;
  stages: ReadinessStage[];
  issues: ReadinessCheck[];
};

export type Project = {
  deliveryReview?: DeliveryReview;
  provenance?: {
    origin: "model";
    label: string;
    generatedAt: string;
  };
  title: string;
  idea: string;
  oneLiner: string;
  decomposition: RequirementDecomposition;
  brief: { problem: string; solution: string; goal: string; constraints: string };
  users: Array<{ actorId: string; name: string; role: string; description: string; tags: string[]; jobs: string[]; painPoints: string[]; successSignals: string[]; evidence: string; primary?: boolean }>;
  flow: Array<{ title: string; description: string; actorId: string; actor: string; scenarioId: string; preconditions: string[]; inputs: string[]; systemActions: string[]; outputs: string[]; exceptions: string[]; screenId: string }>;
  features: Array<{ id: string; title: string; description: string; value: string; priority: "P0" | "P1" | "P2"; userStory: string; requirementIds: string[]; scenarioIds: string[]; preconditions: string[]; acceptanceCriteria: string[]; businessRules: string[]; edgeCases: string[]; dependencies: string[] }>;
  prototype: Array<{ id: string; label: string; title: string; description: string; cta: string; route: string; featureIds: string[]; layout: string[]; components: string[]; states: string[]; interactions: string[]; dataBindings: string[]; accessibility: string[] }>;
  tech: { conclusion: string; score: number; summary: string; stack: string[]; risks: string[]; architecture: Array<{ title: string; description: string; primary?: boolean }>; assumptions: string[]; verificationPlan: string[]; operationalNotes: string[] };
  docs: Array<{ title: string; description: string; type: string; highlight?: boolean }>;
  engineering: EngineeringDesign;
  readiness?: DevelopmentReadiness;
};
