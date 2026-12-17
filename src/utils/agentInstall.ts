// SiYuan serves both protocols on the desktop kernel port. Its local
// certificate may be trusted by Electron alone. Keep remote origins intact.
export function agentBaseUrl(origin: string): string {
  if (!/^https?:\/\//i.test(origin)) return 'http://127.0.0.1:6806';
  const url = new URL(origin);
  if (url.protocol === 'https:' && url.port &&
      ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) {
    url.protocol = 'http:';
  }
  return url.origin;
}

export function windowsInstallCommand(baseUrl: string, pluginName: string, token = ''): string {
  const quote = (value: string) => "'" + value.replace(/[\r\n\0]/g, '')
    .replace(/['\u2018\u2019\u201a\u201b]/g, ch => ch + ch) + "'";
  const scriptUrl = quote(`${baseUrl}/plugin/private/${pluginName}/install.ps1`);
  const auth = token.trim()
    ? `$token = ${quote(token.trim())}`
    : `$secret = Read-Host '思源 API Token' -AsSecureString; $token = [PSCredential]::new('siyuan', $secret).GetNetworkCredential().Password.Trim()`;
  return `& { $ErrorActionPreference = 'Stop'; ${auth}; if (!$token) { throw '请输入思源 API Token' }; $script = Invoke-RestMethod -Uri ${scriptUrl} -MaximumRedirection 0 -Headers @{Authorization="Token $token"}; & ([scriptblock]::Create($script)) -BaseUrl ${quote(baseUrl)} -Token $token }`;
}
