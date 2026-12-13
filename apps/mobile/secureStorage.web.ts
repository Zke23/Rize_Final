export async function getItemAsync(key: string): Promise<string | null> {
  return globalThis.localStorage.getItem(key);
}

export async function setItemAsync(key: string, value: string): Promise<void> {
  globalThis.localStorage.setItem(key, value);
}

export async function deleteItemAsync(key: string): Promise<void> {
  globalThis.localStorage.removeItem(key);
}
