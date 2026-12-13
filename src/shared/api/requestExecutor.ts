import type { ResolvedApiRequest } from '../types/resolvedApiRequest';
import type { ApiResponse } from './apiRequestRunner';

/**
 * Abstraction over the transport layer that executes a fully resolved HTTP request.
 *
 * Implementations handle the actual network call; the renderer uses IPC to the
 * main process, the main process uses Node `http`/`https` directly, and worker
 * threads use a stripped-down Node-only executor.
 */
export interface RequestExecutor {
    execute<T = any>(resolved: ResolvedApiRequest): Promise<ApiResponse<T>>;
}
