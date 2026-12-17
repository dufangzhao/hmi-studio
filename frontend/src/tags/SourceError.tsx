export function SourceError({ detail }: { detail: string }) {
  const reason = detail.includes('ADS_TARGET_NOT_ALLOWED')
    ? '此连接尚未获准访问，请联系管理员核对 PLC 地址与端口。'
    : detail.includes('FORBIDDEN') ? '当前账号不能执行此操作，请联系管理员。'
    : detail.includes('INVALID_ADS_TARGET') ? '连接参数无效，请核对 AMS NetID 和端口。'
    : detail.includes('超时') ? '连接超时，请检查网络和 PLC 地址后重试。'
    : '请求未完成，请检查上位机服务和通信参数后重试。'
  return <div>{reason}<details><summary>技术详情</summary>{detail}</details></div>
}
