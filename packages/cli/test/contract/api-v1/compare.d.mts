export type VaryType = "string" | "int" | "iso8601" | { regex: string };
export interface RequestExample { as?: string; method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; headers?: Record<string, string>; body?: unknown }
export interface ResponseExample { status?: number; headers?: Record<string, string>; body?: unknown; vary?: Record<string, VaryType>; capture?: Record<string, string>; lost?: true }
export interface RequestStep { request: RequestExample; response: ResponseExample; observe?: true }
export type Step = RequestStep | { upload: { as: string; id: string; files: Record<string, string> } } | { parallel: RequestStep[] };
export interface ContractCase { format: 1; id: string; title: string; spec_ref: string; client: "any" | "server" | `cli-${number}.${number}`; steps: Step[] }

export function typeMatches(type: VaryType, value: unknown): boolean;
export function pointerGet(root: unknown, pointer: string): unknown;
export function interpolate<T>(value: T, vars: Record<string, unknown>): T;
export function capture(body: unknown, spec: Record<string, string> | undefined, vars: Record<string, unknown>): void;
export function diffBody(expected: unknown, actual: unknown, vary?: Record<string, VaryType>, at?: string): string[];
export function diffRequest(expected: { method: string; path: string; headers?: Record<string, string>; body?: unknown }, actual: { method: string; path: string; headers?: Record<string, string>; body?: unknown }, mode?: "exact" | "subset"): string[];
export function validateCase(c: unknown, name: string): string[];
export function runsOn(c: ContractCase): boolean;
export function requestMode(c: ContractCase, era: string): "exact" | "subset";
export function manifestOf(files: Record<string, string>): Promise<{ path: string; sha256: string; size: number }[]>;
