// A pin is intent. Count accepted steps only, so an unresolved pin cannot grant
// the same milestone twice or silently advance a different class level.
export function inspectPlan(steps) {
  const counts = new Map();
  return steps.map((step) => {
    const expected = (counts.get(step.progressionRef) ?? 0) + 1;
    const conflict = step.progressionLevel !== undefined && step.progressionLevel !== expected;
    if (!conflict) counts.set(step.progressionRef, expected);
    return { step, expected, conflict };
  });
}

export function rankWarning({ step, expected }, name) {
  return {
    severity: "warning",
    code: "advancement.rankConflict",
    level: step.level,
    message: `Level ${step.level} is pinned to ${name} ${step.progressionLevel}. Earlier choices make the next rank ${name} ${expected}. This step is saved but excluded from previews.`,
  };
}
