/**
 * Declarative `CausalTraceBuffer -> .webmcp v1` compiler facade (`docs/WEBMCP_SPEC.md`).
 */

export {
  CausalTraceBuffer,
  deriveSiteIdFromOrigin,
  type CompileTraceOptions,
  type CompileTraceResult,
  type RecordedTraceEntry,
} from './trace-reduce';
export { compileCausalTraceToWebMcp, compileTraceToWebMcp } from './step-emit';
