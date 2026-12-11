export type NetworkScope = "preprod" | `yaci:${string}`;

export function isNetworkScope(value: string): value is NetworkScope {
  return value === "preprod" || /^yaci:[a-z0-9][a-z0-9-]{0,47}$/.test(value);
}

export function networkLabel(scope: NetworkScope) {
  return scope === "preprod" ? "Cardano Preprod" : "Cardano Yaci · " + scope.slice(5);
}
