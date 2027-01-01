// Only import in a child that loads project modules. Prefer the project's
// package. A fresh offline starter can use the same Three as Review.
import { registerHooks } from "node:module";

if (typeof registerHooks === "function") {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context);
      } catch (err) {
        if (specifier === "three" || specifier.startsWith("three/")) {
          return nextResolve(specifier, { ...context, parentURL: import.meta.url });
        }
        throw err;
      }
    },
  });
}
