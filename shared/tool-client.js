// Calls a tool on the service worker using the { id, tool, input } /
// { id, ok, data|error } envelope from the architecture doc's
// message-passing design. Shared by every extension page that calls
// tools (popup, reader) so there is exactly one implementation of the
// envelope, not one per page.

export function callTool(tool, input) {
  const id = crypto.randomUUID();

  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type: "TOOL_CALL", id, tool, input }, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!response.ok) {
        reject(Object.assign(new Error(response.error.message), { code: response.error.code }));
        return;
      }
      resolve(response.data);
    });
  });
}
