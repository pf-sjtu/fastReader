// loadAll 前完成所有分区注册，也供初始化向导写入完整的默认基线。
import '@/stores/ai-config'
import '@/stores/processing'
import '@/stores/webdav'
import '@/stores/prompts'
import '@/stores/processingHistory'
import '@/stores/batchQueueStore'
import '@/stores/usage'
import '@/stores/modelQuirks'
import '@/stores/collections'
import { installPricingProviders } from '@/services/pricingBridge'

installPricingProviders()

// 共享状态合并和落盘仅在认证通过后加载。
export { installAutoFlush, loadAll } from './sharedState'
