import computerCoreDescription from "../../prompts/tools/computer-core.md" with { type: "text" };
import computerDescription from "../../prompts/tools/computer.md" with { type: "text" };
// @ts-ignore Bun < 1.5.0 types this text import as a module; 1.5.0 accepts it.
import computerJavascript from "./prelude.js" with { type: "text" };
import computerPython from "./prelude.py" with { type: "text" };
import { withPreludeArguments } from "../prelude-arguments";
import { unknownOptionsMessage } from "./option-errors";

/** Static eval-facade assets loaded only when a kernel first requests computer preludes. */
export const computerPreludeAssets = {
	documentation: computerDescription,
	firstCallDocumentation: computerCoreDescription,
	javascript: withPreludeArguments(
		computerJavascript.replace(
			"/* COMPUTER_OPTION_VALIDATOR */",
			`const unknownOptionsMessage = ${unknownOptionsMessage.toString()};`,
		),
	),
	python: computerPython,
} as const;
