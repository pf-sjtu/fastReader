import type { FailureKind } from './classify'
import type { RunStopReason } from './run'

export const reasons: Record<FailureKind | RunStopReason, string> = {
  key: '服务商拒绝了密钥',
  login: '登录已过期',
  settings: '请检查服务商设置和访问权限',
  permission: '服务商连续两次拒绝访问，请检查权限',
  model: '模型不存在',
  quota: '余额或配额不足',
  length: '内容超长，请选择上下文更长的模型',
  refused: '内容被拒，请检查章节内容或更换模型',
  rate: '请求受到限流，请稍后再试',
  service: '网络或服务异常，请恢复连接后再试',
  unknown: '请求失败，原因未明',
  provider_changed: '服务商配置已更改，请确认后再继续',
  budget: '已达到费用上限，已暂停',
  network: '网络请求连续失败，已暂停',
}
