declare const made: unique symbol;

/**
 * Everyone who opens a video reads what is saved for it, so only values this server made or checked may be saved.
 * A request body never has this type, and passing one to a save function is a compile error.
 */
export type ServerMade<T> = T & { readonly [made]: true };

/** Call this only where the value is made or checked, never to silence the compiler at the place it is saved. */
export const serverMade = <T>(value: T) => value as ServerMade<T>;
