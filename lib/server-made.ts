// A private member, because TypeScript drops those when an object is copied: { ...checked, title: body.title } is not ServerMade.
declare class Made {
  private readonly made: true;
}

/**
 * Everyone who opens a video reads what is saved for it, so only values this server made or checked may be saved.
 * Passing a request body, or a changed copy, to a save function is a compile error.
 */
export type ServerMade<T extends object> = T & Made;

// JSON bodies are often typed any, which the compiler lets through. This catches those when the save runs.
const known = new WeakSet<object>();

/** Call this only where the value is made or checked, never to silence an error at the place it is saved. */
export function serverMade<T extends object>(value: T) {
  known.add(value);
  return value as ServerMade<T>;
}

export function requireServerMade(...values: ServerMade<object>[]) {
  if (!values.every(value => known.has(value))) {
    throw new Error('Only values this server made or checked can be saved for everyone. Get them from serverCaptions, ownCaptions, savedDetails or lookUpVideoInfo.');
  }
}
