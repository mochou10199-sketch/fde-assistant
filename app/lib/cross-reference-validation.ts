export type CrossReferenceScope = "discovery" | "flow" | "features" | "experience" | "full";

export type CrossReferenceIssue = {
  path: string;
  code: string;
  message: string;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asRecords(value: unknown) {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

function asStrings(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim()) : [];
}

function unique(values: readonly string[]) {
  return new Set(values).size === values.length;
}

function issue(path: string, code: string, message: string): CrossReferenceIssue {
  return { path, code, message };
}

/**
 * Canonicalizes display-name aliases after a model response has been parsed.
 * actorId is the stable relationship key; the actor's name is therefore the
 * only safe source for derived user/scenario/flow display names. Unknown IDs
 * are left untouched so the validator can still report the actionable error.
 */
export function canonicalizeActorReferences(value: unknown) {
  const project = asRecord(value);
  const decomposition = asRecord(project.decomposition);
  const actors = asRecords(decomposition.actors);
  const namesById = new Map(
    actors
      .map((actor) => [String(actor.id ?? "").trim(), String(actor.name ?? "").trim()] as const)
      .filter(([id, name]) => id && name),
  );
  const canonicalName = (record: Record<string, unknown>) => {
    const actorId = String(record.actorId ?? "").trim();
    const name = namesById.get(actorId);
    return name ? { ...record, name } : record;
  };
  const canonicalActor = (record: Record<string, unknown>) => {
    const actorId = String(record.actorId ?? "").trim();
    const name = namesById.get(actorId);
    return name ? { ...record, actor: name } : record;
  };
  const nextDecomposition = {
    ...decomposition,
    scenarios: asRecords(decomposition.scenarios).map((scenario) => {
      const actorId = String(scenario.actorId ?? "").trim();
      const name = namesById.get(actorId);
      return name ? { ...scenario, actor: name } : scenario;
    }),
  };
  return {
    ...project,
    decomposition: nextDecomposition,
    users: asRecords(project.users).map(canonicalName),
    flow: asRecords(project.flow).map(canonicalActor),
  };
}

function addMissingReferences(
  issues: CrossReferenceIssue[],
  path: string,
  values: readonly string[],
  allowed: ReadonlySet<string>,
  label: string,
) {
  values.forEach((value) => {
    if (!allowed.has(value)) issues.push(issue(path, "missing_reference", `${label} ${value} 不存在于当前项目`));
  });
}

/**
 * Validates relationships between stages. Prompts may guide a model, but only
 * this executable contract can decide whether a checkpoint is safe to merge.
 */
export function crossReferenceIssues(value: unknown, scope: CrossReferenceScope = "full"): CrossReferenceIssue[] {
  const project = asRecord(value);
  const decomposition = asRecord(project.decomposition);
  const actors = asRecords(decomposition.actors);
  const users = asRecords(project.users);
  const scenarios = asRecords(decomposition.scenarios);
  const acceptanceCriteria = asRecords(decomposition.acceptanceCriteria);
  const flow = asRecords(project.flow);
  const features = asRecords(project.features);
  const prototype = asRecords(project.prototype);
  const engineering = asRecord(project.engineering);
  const apiContracts = asRecords(engineering.apiContracts);
  const dataEntities = asRecords(engineering.dataEntities);
  const testing = asRecord(engineering.testing);
  const testCases = asRecords(testing.cases);
  const tasks = asRecords(engineering.tasks);
  const traceability = asRecords(engineering.traceability);
  const issues: CrossReferenceIssue[] = [];

  const actorIds = new Set(actors.map((actor) => String(actor.id ?? "").trim()).filter(Boolean));
  const scenarioIds = new Set(scenarios.map((scenario) => String(scenario.id ?? "").trim()).filter(Boolean));
  const requirementIds = new Set(acceptanceCriteria.map((criterion) => String(criterion.id ?? "").trim()).filter(Boolean));
  const screenIds = new Set(prototype.map((screen) => String(screen.id ?? "").trim()).filter(Boolean));
  const featureIds = new Set(features.map((feature) => String(feature.id ?? "").trim()).filter(Boolean));

  if (scope === "discovery" || scope === "flow" || scope === "experience" || scope === "full") {
    const actorIdList = actors.map((actor) => String(actor.id ?? "").trim());
    if (actorIdList.some((id) => !id)) issues.push(issue("decomposition.actors", "missing_reference", "每个需求角色必须有稳定 actor id"));
    if (!unique(actorIdList.filter(Boolean))) issues.push(issue("decomposition.actors", "duplicate_reference", "需求角色 actor id 必须唯一"));
    if (!unique(actors.map((actor) => String(actor.name ?? "").trim()).filter(Boolean))) issues.push(issue("decomposition.actors", "duplicate_reference", "需求角色名称必须唯一，避免关联歧义"));
    users.forEach((user, index) => {
      const actorId = String(user.actorId ?? "").trim();
      const userName = String(user.name ?? "").trim();
      if (!actorId || !actorIds.has(actorId)) issues.push(issue(`users[${index}].actorId`, "missing_reference", `用户必须关联真实需求角色，当前 actorId 为 ${actorId || "空"}`));
      const actorRecord = actors.find((candidate) => String(candidate.id ?? "").trim() === actorId);
      if (actorRecord && userName && userName !== String(actorRecord.name ?? "").trim()) issues.push(issue(`users[${index}].name`, "conflicting_reference", "用户名称必须与 actorId 指向的角色名称一致"));
    });
    scenarios.forEach((scenario, index) => {
      const actorId = String(scenario.actorId ?? "").trim();
      const actor = String(scenario.actor ?? "").trim();
      if (!actorId || !actorIds.has(actorId)) issues.push(issue(`decomposition.scenarios[${index}].actorId`, "missing_reference", `场景必须关联真实需求角色，当前 actorId 为 ${actorId || "空"}`));
      const actorRecord = actors.find((candidate) => String(candidate.id ?? "").trim() === actorId);
      if (actorRecord && actor && actor !== String(actorRecord.name ?? "").trim()) issues.push(issue(`decomposition.scenarios[${index}].actor`, "conflicting_reference", "场景 actor 必须与 actorId 指向的角色名称一致"));
    });
    const scenarioIdList = scenarios.map((scenario) => String(scenario.id ?? "").trim()).filter(Boolean);
    if (!unique(scenarioIdList)) issues.push(issue("decomposition.scenarios", "duplicate_reference", "场景 ID 必须唯一"));
    const acceptanceIdList = acceptanceCriteria.map((criterion) => String(criterion.id ?? "").trim()).filter(Boolean);
    if (!unique(acceptanceIdList)) issues.push(issue("decomposition.acceptanceCriteria", "duplicate_reference", "验收标准 ID 必须唯一"));
  }

  if (scope === "flow" || scope === "features" || scope === "experience" || scope === "full") {
    flow.forEach((step, index) => {
      const actorId = String(step.actorId ?? "").trim();
      const actor = String(step.actor ?? "").trim();
      const scenarioId = String(step.scenarioId ?? "").trim();
      const screenId = String(step.screenId ?? "").trim();
      if (!actorId || !actorIds.has(actorId)) issues.push(issue(`flow[${index}].actorId`, "missing_reference", `流程必须关联真实需求角色，当前 actorId 为 ${actorId || "空"}`));
      const actorRecord = actors.find((candidate) => String(candidate.id ?? "").trim() === actorId);
      if (actorRecord && actor && actor !== String(actorRecord.name ?? "").trim()) issues.push(issue(`flow[${index}].actor`, "conflicting_reference", "流程 actor 必须与 actorId 指向的角色名称一致"));
      if (!scenarioId || !scenarioIds.has(scenarioId)) issues.push(issue(`flow[${index}].scenarioId`, "missing_reference", `流程必须关联真实业务场景，当前 scenarioId 为 ${scenarioId || "空"}`));
      if ((scope === "experience" || scope === "full") && (!screenId || !screenIds.has(screenId))) issues.push(issue(`flow[${index}].screenId`, "missing_reference", `流程必须关联真实原型页面，当前 screenId 为 ${screenId || "空"}`));
    });
    const referencedScenarioIds = new Set(flow.map((step) => String(step.scenarioId ?? "").trim()).filter(Boolean));
    scenarios.forEach((scenario, index) => {
      const id = String(scenario.id ?? "").trim();
      if (id && !referencedScenarioIds.has(id)) issues.push(issue(`decomposition.scenarios[${index}].id`, "orphan_reference", `场景 ${id} 没有被任何流程步骤实现`));
    });
  }

  if (scope === "features" || scope === "experience" || scope === "full") {
    const featureToScreens = new Map<string, Set<string>>();
    prototype.forEach((screen, screenIndex) => {
      const screenId = String(screen.id ?? "").trim();
      const relatedFeatureIds = asStrings(screen.featureIds);
      if (!relatedFeatureIds.length) issues.push(issue(`prototype[${screenIndex}].featureIds`, "missing_reference", `原型页面 ${screenId || screenIndex + 1} 至少要关联一个 MVP 功能`));
      addMissingReferences(issues, `prototype[${screenIndex}].featureIds`, relatedFeatureIds, featureIds, "功能");
      relatedFeatureIds.forEach((featureId) => {
        const screens = featureToScreens.get(featureId) ?? new Set<string>();
        screens.add(screenId);
        featureToScreens.set(featureId, screens);
      });
    });
    const referencedAcceptanceIds = new Set<string>();
    features.forEach((feature, featureIndex) => {
      const featureId = String(feature.id ?? "").trim();
      const relatedRequirementIds = asStrings(feature.requirementIds);
      const relatedScenarioIds = asStrings(feature.scenarioIds);
      if (!relatedRequirementIds.length) issues.push(issue(`features[${featureIndex}].requirementIds`, "missing_reference", `功能 ${featureId || featureIndex + 1} 至少要关联一个需求验收标准`));
      if (!relatedScenarioIds.length) issues.push(issue(`features[${featureIndex}].scenarioIds`, "missing_reference", `功能 ${featureId || featureIndex + 1} 至少要关联一个业务场景`));
      addMissingReferences(issues, `features[${featureIndex}].requirementIds`, relatedRequirementIds, requirementIds, "验收标准");
      addMissingReferences(issues, `features[${featureIndex}].scenarioIds`, relatedScenarioIds, scenarioIds, "场景");
      relatedRequirementIds.forEach((id) => referencedAcceptanceIds.add(id));
      if (scope !== "features" && !featureToScreens.has(featureId)) issues.push(issue(`features[${featureIndex}].id`, "orphan_reference", `功能 ${featureId || featureIndex + 1} 没有被任何原型页面承载`));
    });
    acceptanceCriteria.forEach((criterion, index) => {
      const id = String(criterion.id ?? "").trim();
      if (id && !referencedAcceptanceIds.has(id)) issues.push(issue(`decomposition.acceptanceCriteria[${index}].id`, "orphan_reference", `验收标准 ${id} 没有被任何 MVP 功能引用`));
    });
    if (scope === "features") return issues;
    // Core flow steps must resolve to real screens. Auxiliary screens can
    // instead be owned by a real MVP feature (validated above), such as a
    // summary, settings or detail screen outside the main flow.
  }

  if (scope === "full") {
    const apiIds = new Set(apiContracts.map((api) => String(api.id ?? "").trim()).filter(Boolean));
    const entityNames = new Set(dataEntities.map((entity) => String(entity.name ?? "").trim()).filter(Boolean));
    const testIds = new Set(testCases.map((testCase) => String(testCase.id ?? "").trim()).filter(Boolean));
    const taskIds = new Set(tasks.map((task) => String(task.id ?? "").trim()).filter(Boolean));
    const traceKeys = new Set<string>();
    const tracedApis = new Set<string>();
    const tracedEntities = new Set<string>();
    const tracedTests = new Set<string>();
    const tracedTasks = new Set<string>();
    traceability.forEach((trace, index) => {
      const requirementId = String(trace.requirementId ?? "").trim();
      const featureId = String(trace.featureId ?? "").trim();
      const screenId = String(trace.screenId ?? "").trim();
      const apiId = String(trace.apiId ?? "").trim();
      const entityName = String(trace.entityName ?? "").trim();
      const taskId = String(trace.taskId ?? "").trim();
      const key = [requirementId, featureId, screenId, apiId, entityName, asStrings(trace.testIds).join(","), taskId].join("|");
      if (traceKeys.has(key)) issues.push(issue(`engineering.traceability[${index}]`, "duplicate_reference", "追踪矩阵关系不得重复"));
      traceKeys.add(key);
      addMissingReferences(issues, `engineering.traceability[${index}].requirementId`, [requirementId], requirementIds, "验收标准");
      addMissingReferences(issues, `engineering.traceability[${index}].featureId`, [featureId], featureIds, "功能");
      addMissingReferences(issues, `engineering.traceability[${index}].screenId`, [screenId], screenIds, "页面");
      addMissingReferences(issues, `engineering.traceability[${index}].apiId`, [apiId], apiIds, "API");
      addMissingReferences(issues, `engineering.traceability[${index}].entityName`, [entityName], entityNames, "数据实体");
      addMissingReferences(issues, `engineering.traceability[${index}].taskId`, [taskId], taskIds, "任务");
      addMissingReferences(issues, `engineering.traceability[${index}].testIds`, asStrings(trace.testIds), testIds, "测试");
      tracedApis.add(apiId); tracedEntities.add(entityName); tracedTasks.add(taskId); asStrings(trace.testIds).forEach((id) => tracedTests.add(id));
      const feature = features.find((candidate) => String(candidate.id ?? "").trim() === featureId);
      if (feature && !asStrings(feature.requirementIds).includes(requirementId)) issues.push(issue(`engineering.traceability[${index}].requirementId`, "conflicting_reference", `追踪关系中的 ${requirementId} 不属于功能 ${featureId} 声明的 requirementIds`));
      const screen = prototype.find((candidate) => String(candidate.id ?? "").trim() === screenId);
      if (screen && !asStrings(screen.featureIds).includes(featureId)) issues.push(issue(`engineering.traceability[${index}].screenId`, "conflicting_reference", `追踪关系中的页面 ${screenId} 没有声明承载功能 ${featureId}`));
    });
    apiIds.forEach((id) => { if (!tracedApis.has(id)) issues.push(issue("engineering.traceability", "coverage_gap", `API ${id} 没有被追踪矩阵覆盖`)); });
    entityNames.forEach((name) => { if (!tracedEntities.has(name)) issues.push(issue("engineering.traceability", "coverage_gap", `数据实体 ${name} 没有被追踪矩阵覆盖`)); });
    testIds.forEach((id) => { if (!tracedTests.has(id)) issues.push(issue("engineering.traceability", "coverage_gap", `测试 ${id} 没有被追踪矩阵覆盖`)); });
    taskIds.forEach((id) => { if (!tracedTasks.has(id)) issues.push(issue("engineering.traceability", "coverage_gap", `任务 ${id} 没有被追踪矩阵覆盖`)); });
  }

  return issues;
}

export function formatCrossReferenceIssues(issues: readonly CrossReferenceIssue[], limit = 8) {
  return issues.slice(0, limit).map((item) => `${item.path}：${item.message}`).join("；");
}
