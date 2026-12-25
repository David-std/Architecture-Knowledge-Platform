import { genericExtractor } from "./generic.js";
import { jvmExtractor } from "./jvm.js";
import type { LanguageExtractor } from "./model.js";
import { pythonExtractor } from "./python.js";
import { typescriptExtractor } from "./typescript.js";

/** Every reader there is: first those that know the types of their language. */
export const allReaders = (
  options: Parameters<typeof typescriptExtractor>[0] = {},
): readonly LanguageExtractor[] => [
  typescriptExtractor(options),
  jvmExtractor(),
  pythonExtractor(),
  genericExtractor(),
];
