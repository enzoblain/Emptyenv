import type { AccountTools } from './account.ts';
import type { Vercel } from './vercel.ts';

/** What the deployment acts with. Tests give fake ones. */
export interface Tools extends AccountTools {
  vercel: Vercel;
  /** Asks the person at the terminal. */
  ask: (question: string) => Promise<string>;
}

/** What the command line can ask for. */
export interface Options {
  scope?: string | undefined;
  testXlm?: boolean | undefined;
  /** Runs the token spike once more, whatever it said before. */
  measureAgain?: boolean | undefined;
  /** Refusal made by hand, if the preview could not be reached from here. */
  previewTransaction?: string | undefined;
}
