// AI 设置：只支持 OpenAI 兼容接口；密钥保存后不再回显
import { useEffect, useState } from "react";
import type { AiConfigView } from "../../lib/ai.ts";

export function Settings() {
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [timeoutMs, setTimeoutMs] = useState(60_000);
  const [hasKey, setHasKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    void (async () => {
      try {
        apply(await window.ebbinghaus.getAiConfig());
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "读取配置失败");
      }
    })();
  }, []);

  function apply(config: AiConfigView): void {
    setBaseUrl(config.baseUrl);
    setModel(config.model);
    setTimeoutMs(config.timeoutMs);
    setHasKey(config.hasKey);
  }

  function draft(clearKey = false) {
    return {
      baseUrl,
      model,
      apiKey: apiKey.trim() || undefined,
      timeoutMs,
      clearKey,
    };
  }

  async function save(clearKey = false): Promise<void> {
    if (busy) {
      return;
    }
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const config = await window.ebbinghaus.saveAiConfig(draft(clearKey));
      apply(config);
      setApiKey("");
      setStatus(clearKey ? "密钥已清除" : "已保存");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function test(): Promise<void> {
    if (busy) {
      return;
    }
    setBusy(true);
    setError("");
    setStatus("正在连接…");
    try {
      const result = await window.ebbinghaus.testAiConnection(draft());
      setStatus(result.ok ? result.message : "");
      if (!result.ok) {
        setError(result.message);
      }
    } catch (cause) {
      setStatus("");
      setError(cause instanceof Error ? cause.message : "测试失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel settings-panel">
      <header className="drag-region import-header">
        <div>
          <h1 className="panel-title">AI 设置</h1>
          <p className="panel-hint">兼容 OpenAI 接口的服务都能用，例如 DeepSeek、Ollama、OpenRouter</p>
        </div>
        <button
          className="icon-button no-drag"
          aria-label="关闭"
          onClick={() => window.ebbinghaus.hideWindow()}
        >
          ×
        </button>
      </header>

      <div className="settings-body no-drag">
        <label className="form-field">
          <span>Base URL</span>
          <input
            className="text-input"
            type="text"
            placeholder="https://api.deepseek.com/v1"
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            spellCheck={false}
          />
          <small>本地模型可填 http://127.0.0.1:11434/v1</small>
        </label>

        <div className="form-row">
          <label className="form-field">
            <span>模型</span>
            <input
              className="text-input"
              type="text"
              placeholder="deepseek-chat"
              value={model}
              onChange={(event) => setModel(event.target.value)}
              spellCheck={false}
            />
          </label>
          <label className="form-field form-field-narrow">
            <span>超时（秒）</span>
            <input
              className="text-input"
              type="number"
              min={5}
              max={300}
              value={Math.round(timeoutMs / 1000)}
              onChange={(event) => setTimeoutMs((Number(event.target.value) || 60) * 1000)}
            />
          </label>
        </div>

        <label className="form-field">
          <span>API Key</span>
          <input
            className="text-input"
            type="password"
            placeholder={hasKey ? "已保存，留空表示不修改" : "只保存在本机，不会进入备份"}
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            spellCheck={false}
          />
        </label>

        <p className="settings-note">
          只有点击「AI 出题」时才会把选中的内容发送到上面配置的服务商；密钥用系统凭据加密保存，
          不写日志，也不会进入完整备份。
        </p>

        {error ? <p className="error-text">{error}</p> : null}
        {status ? <p className="panel-hint">{status}</p> : null}

        <div className="settings-actions">
          <button className="primary-button" onClick={() => void save()} disabled={busy}>
            保存
          </button>
          <button className="reveal-button" onClick={() => void test()} disabled={busy}>
            测试连接
          </button>
          {hasKey ? (
            <button
              className="link-button danger"
              onClick={() => void save(true)}
              disabled={busy}
            >
              清除密钥
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
