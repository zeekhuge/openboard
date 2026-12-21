/**
 * In-memory stand-in for the browser's sessionStorage.
 *
 * Each instance models one tab: a reload keeps the entries, a new tab starts
 * with an empty store.
 */
export class FakeSessionStorage {
  private readonly entries: Map<string, string>;

  constructor(entries: Map<string, string> = new Map()) {
    this.entries = entries;
  }

  get length(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }

  getItem(key: string): string | null {
    return this.entries.has(key) ? this.entries.get(key)! : null;
  }

  key(index: number): string | null {
    return Array.from(this.entries.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.entries.delete(key);
  }

  setItem(key: string, value: string): void {
    this.entries.set(key, String(value));
  }
}
