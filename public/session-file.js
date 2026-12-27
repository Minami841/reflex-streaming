'use strict';

(() => {
  const maximumSize = 16 * 1024 * 1024;
  const chunkSize = 16 * 1024;

  window.bindSessionFiles = (channel, { isEnabled, onFile, onStatus, onMessage }) => {
    let incoming;
    let sending = false;
    let receiving = false;
    let awaitingResult;
    channel.binaryType = 'arraybuffer';

    function send(message) {
      if (channel.readyState === 'open') channel.send(JSON.stringify(message));
    }

    channel.addEventListener('message', async ({ data }) => {
      if (data instanceof ArrayBuffer) {
        if (!incoming || !isEnabled() || data.byteLength === 0 || data.byteLength > chunkSize ||
            incoming.bytes + data.byteLength > incoming.size) {
          incoming = undefined;
          channel.close();
          return;
        }
        incoming.chunks.push(data);
        incoming.bytes += data.byteLength;
        return;
      }
      if (typeof data !== 'string' || data.length > 100_000) return;
      let message;
      try { message = JSON.parse(data); } catch { return; }
      if (message?.type === 'file:start') {
        if (!isEnabled() || incoming || receiving || typeof message.name !== 'string' ||
            !message.name || message.name.length > 200 || !Number.isInteger(message.size) ||
            message.size < 0 || message.size > maximumSize) {
          channel.close();
          return;
        }
        incoming = { name: message.name, size: message.size, bytes: 0, chunks: [] };
      } else if (message?.type === 'file:end') {
        const file = incoming;
        incoming = undefined;
        if (!file || file.bytes !== file.size || !isEnabled()) return;
        receiving = true;
        try {
          const accepted = await onFile(file.name, new Blob(file.chunks));
          send({ type: 'file:result', accepted });
        } catch {
          send({ type: 'file:result', accepted: false });
        } finally {
          receiving = false;
        }
      } else if (message?.type === 'file:result') {
        awaitingResult?.(message.accepted === true);
      } else {
        try { await onMessage(message); } catch { onStatus('会话工具操作失败。'); }
      }
    });
    channel.addEventListener('close', () => {
      incoming = undefined;
      awaitingResult?.(null);
    });

    async function sendFile(file) {
      if (sending || !file || !isEnabled() || channel.readyState !== 'open') return;
      if (file.size > maximumSize || file.name.length > 200) {
        onStatus('请选择不超过 16 MiB、文件名不超过 200 个字符的文件。');
        return;
      }
      sending = true;
      try {
        send({ type: 'file:start', name: file.name, size: file.size });
        for (let offset = 0; offset < file.size; offset += chunkSize) {
          while (channel.bufferedAmount > 256 * 1024 && channel.readyState === 'open') {
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          if (channel.readyState !== 'open' || !isEnabled()) throw new Error('Transfer closed');
          channel.send(await file.slice(offset, offset + chunkSize).arrayBuffer());
        }
        onStatus('文件已发送，等待对端确认。');
        const accepted = await new Promise((resolve) => {
          const timeout = setTimeout(() => {
            awaitingResult(null);
            channel.close();
          }, 120_000);
          awaitingResult = (result) => {
            clearTimeout(timeout);
            awaitingResult = undefined;
            resolve(result);
          };
          send({ type: 'file:end' });
        });
        onStatus(accepted === null ? '未收到文件接收确认。' : accepted ? '对端已接收文件。' : '对端未保存文件。');
      } catch {
        channel.close();
        onStatus('文件传输中断。');
      } finally {
        sending = false;
      }
    }
    return { send, sendFile };
  };
})();
