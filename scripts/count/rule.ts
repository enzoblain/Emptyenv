// What the count looks for, kept apart from the GitHub calls so that it can be
// tested and quoted. docs/problem.md explains it: change both together.

/** Files read in each repository: READMEs and environment templates, never a real `.env`. */
export const README_FILE = /^readme(\.(md|mdx|markdown|rst|txt))?$/i;
export const ENV_TEMPLATE_FILE =
  /^(\.?env(\.[\w-]+)*\.(example|sample|template)|\.env\.(example|sample|template)(\.[\w-]+)*)$/i;
const VERCEL_FILE = /^(vercel\.json|\.vercelignore)$/;
const VENDORED = /(^|\/)(node_modules|vendor|target|dist|build|\.next)\//;

/** A variable named after Stellar or Soroban that holds a secret. */
export const STELLAR_NAMED = /(STELLAR|SOROBAN|HORIZON).*(SECRET|PRIVATE_KEY|SEED)|(SECRET|PRIVATE_KEY|SEED).*(STELLAR|SOROBAN|HORIZON)/;
/** A variable named after a Stellar account role, followed by "secret". */
export const ROLE_NAMED =
  /(^|_)(ADMIN|SERVER|BACKEND|SOURCE|SIGNER|SPONSOR|ISSUER|DISTRIBUTOR|DISTRIBUTION|TREASURY|FUNDER|FUNDING|PAYER|PAYOUT|ESCROW|PLATFORM|MASTER|DEPLOYER|RELAYER|FAUCET|OPERATOR|ORACLE|KEEPER|MERCHANT|WALLET)_SECRET(_KEY|_SEED)?(_|$)/;
/** Secrets of something else than an account. */
export const NOT_A_KEY =
  /WEBHOOK|JWT|SESSION|CLIENT_SECRET|API_SECRET|SECRET_MANAGER|ENCRYPT|SECRETS?_(NAME|ARN|PATH|ID|FILE)$/;

/** `NAME=` at the start of a line, commented-out lines excluded. */
export const ASSIGNMENT = /^[ \t]*(?:export[ \t]+)?([A-Z][A-Z0-9_]*)[ \t]*=/gm;
/** The other ways a README asks for a variable: code, table row, list item. */
export const README_FORMS = [
  /process\.env(?:\.|\[["'])([A-Z][A-Z0-9_]*)/g,
  /^[ \t]*\|[ \t]*[`*]*([A-Z][A-Z0-9_]*)[`*]*[ \t]*\|/gm,
  /^[ \t]*[-*+][ \t]+[`*]*`([A-Z][A-Z0-9_]*)`/gm,
];

/** Whether an environment variable name asks for a Stellar secret key. */
export function isStellarSecretName(name: string): boolean {
  return (STELLAR_NAMED.test(name) || ROLE_NAMED.test(name)) && !NOT_A_KEY.test(name);
}

const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The paths of a repository tree that the count reads, shallowest first. */
export function filesToRead(paths: string[], limit: number): string[] {
  return paths
    .filter((path) => !VENDORED.test(path))
    .filter((path) => README_FILE.test(basename(path)) || ENV_TEMPLATE_FILE.test(basename(path)))
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
    .slice(0, limit);
}

export interface RepositoryResult {
  /** Names of the secret key variables asked for, without their values. */
  names: string[];
  inEnvTemplate: boolean;
  inReadme: boolean;
  vercel: boolean;
}

/**
 * Applies the rule to one repository.
 *
 * @param paths every file path of the repository, used for the Vercel files.
 * @param files the content of the files chosen by `filesToRead`.
 */
export function inspect(paths: string[], files: { path: string; text: string }[]): RepositoryResult {
  const names = new Set<string>();
  let inEnvTemplate = false;
  let inReadme = false;
  let vercel = paths.some((path) => !VENDORED.test(path) && VERCEL_FILE.test(basename(path)));
  for (const { path, text } of files) {
    const readme = README_FILE.test(basename(path));
    if (readme && /\bvercel\b/i.test(text)) vercel = true;
    const patterns = readme ? [ASSIGNMENT, ...README_FORMS] : [ASSIGNMENT];
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        const name = match[1]!;
        if (!isStellarSecretName(name)) continue;
        names.add(name);
        if (readme) inReadme = true;
        else inEnvTemplate = true;
      }
    }
  }
  return { names: [...names].sort(), inEnvTemplate, inReadme, vercel };
}
