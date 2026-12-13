interface BenchmarkWorkerRequest {
    pattern: string;
    flags: string;
    text: string;
}

interface BenchmarkWorkerResult {
    executionTimeMs: number;
    matchCount: number;
    error: string | null;
}

const scope = globalThis as unknown as {
    onmessage: ((event: MessageEvent<BenchmarkWorkerRequest>) => void) | null;
    postMessage: (value: BenchmarkWorkerResult) => void;
};

scope.onmessage = (event) => {
    const { pattern, flags, text } = event.data;
    try {
        const regex = new RegExp(pattern, flags.includes("g") ? flags : `${flags}g`);
        const start = performance.now();
        const matches = text.match(regex);
        scope.postMessage({
            executionTimeMs: performance.now() - start,
            matchCount: matches ? matches.length : 0,
            error: null,
        });
    } catch (error) {
        scope.postMessage({
            executionTimeMs: 0,
            matchCount: 0,
            error: error instanceof Error ? error.message : "Regex execution failed",
        });
    }
};

scope.postMessage({ type: "ready" } as unknown as BenchmarkWorkerResult);

export {};
