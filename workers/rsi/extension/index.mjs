export function paperBenchmarkDefinition(agentbenchContract) {
  return {
    id: 'evaluator.paper-benchmark',
    description: 'Adapter entry point for the paper Benchmark worker',
    contract: agentbenchContract,
    configSchema: { type: 'object', properties: {}, additionalProperties: false },
    async create() {
      return {
        async execute() {
          throw new Error('Paper Benchmark evaluator requires a connected Benchmark worker.');
        },
        async dispose() {},
      };
    },
  };
}
