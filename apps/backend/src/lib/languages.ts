/** Whether two people can talk to each other; undefined while either has not said what they speak. */
export function shareLanguage(a: string[] | undefined, b: string[] | undefined): boolean | undefined {
  if (!a?.length || !b?.length) return undefined;
  return a.some((language) => b.includes(language));
}

/** As a ranking signal. Not knowing lies in the middle. */
export function languageSignal(a: string[] | undefined, b: string[] | undefined): number {
  const shared = shareLanguage(a, b);
  return shared === undefined ? 0.5 : shared ? 1 : 0;
}
