export const SYNC_FILES: string[];
export const SYNC_MESSAGE: string;
export function syncBoundaryProblem(changedFiles: string[]): string | undefined;
export function closedIssues(body: string): number[];
export function openCriteria(issueBody: string): string[];
export function unmetCriteria(issueBody: string, prBody: string): string[];
export function closingProblems(prBody: string, read: (number: number) => Promise<string | undefined>): Promise<string[]>;
export function schemaMigrations(addedFiles: string[], read: (file: string) => string): string[];
export function migrationProblem(addedFiles: string[], read: (file: string) => string, prBody: string): string | undefined;
