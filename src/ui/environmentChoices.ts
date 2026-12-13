/**
 * The environment picked for each collection, by collection id. Null means
 * the user chose no environment for it; a missing entry means no choice yet.
 */
export type EnvironmentChoices = Record<string, string | null>

export function parseChoices(value: unknown): EnvironmentChoices {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter(([, id]) => id === null || typeof id === 'string'))
}

/**
 * The environment remembered for a collection: null when none was chosen,
 * undefined when there is no choice, or the chosen one no longer exists.
 */
export function choiceFor<E extends { Id: string }>(
  choices: EnvironmentChoices,
  collectionId: string,
  environments: E[],
): E | null | undefined {
  if (!(collectionId in choices)) return undefined
  const id = choices[collectionId]
  return id === null ? null : environments.find(environment => environment.Id === id)
}

export function forgetEnvironment(choices: EnvironmentChoices, environmentId: string): EnvironmentChoices {
  return Object.fromEntries(Object.entries(choices).filter(([, id]) => id !== environmentId))
}
