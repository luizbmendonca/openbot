const REVEAL_CLASS = "message-revealed";
const RETRY_MS = 150;
const HIGHLIGHT_MS = 2_400;

function findMessage(messageId: string): HTMLElement | null {
  for (const element of document.querySelectorAll<HTMLElement>("[data-message-id]")) {
    if (element.dataset.messageId === messageId) return element;
  }
  return null;
}

/**
 * Scrolls a conversation message into view and marks it for a moment. The conversation may still
 * be loading or switching agents, so it looks for the message a few times; when the message never
 * shows (an old one no longer listed), the conversation simply stays where it opened.
 */
export function revealMessage(messageId: string, attempts = 20): void {
  const element = findMessage(messageId);
  if (!element) {
    if (attempts > 0) window.setTimeout(() => revealMessage(messageId, attempts - 1), RETRY_MS);
    return;
  }
  element.scrollIntoView?.({ block: "center" });
  element.classList.add(REVEAL_CLASS);
  window.setTimeout(() => element.classList.remove(REVEAL_CLASS), HIGHLIGHT_MS);
}
