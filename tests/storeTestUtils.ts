/** 调用方清除模块缓存后，加载应用实际使用的各个 store。 */
export async function loadStores() {
  const [config, ai, processing, webdav, prompts, usage, history] = await Promise.all([
    import('../src/stores/configStore'),
    import('../src/stores/ai-config'),
    import('../src/stores/processing'),
    import('../src/stores/webdav'),
    import('../src/stores/prompts'),
    import('../src/stores/usage'),
    import('../src/stores/processingHistory'),
  ])
  return {
    useConfigStore: config.useConfigStore,
    useAIConfigStore: ai.useAIConfigStore,
    useProcessingStore: processing.useProcessingStore,
    useWebDAVStore: webdav.useWebDAVStore,
    usePromptStore: prompts.usePromptStore,
    useUsageStore: usage.useUsageStore,
    useProcessingHistoryStore: history.useProcessingHistoryStore,
  }
}
