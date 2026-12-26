import { createMemo, createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import type { EmailSend } from "../../../shared/email";
import type { AttachmentSummary, MessageReaction } from "../../../shared/ipc";
import { isThread, MESSAGE_REACTIONS, MORE_MESSAGE_REACTIONS } from "../../../shared/ipc";
import type { ResearchBoard } from "../../../shared/research";
import type { BotMessage, BotProfile } from "../data";
import { AgentAvatar } from "./AgentAvatar";
import { EmailSendStatus } from "./EmailSendStatus";
import { MessageMarkdown } from "./MessageMarkdown";
import { ResearchResultCard } from "./ResearchResult";

/**
 * The messages of a conversation: bubbles, Thinking/tool steps, agent exchanges and research
 * results. The agent's main chat and a research child chat render through this same list; the
 * child chat is read-only (no reactions, replies or menus).
 */
export interface MessageListProps {
  messages: BotMessage[];
  bots: BotProfile[];
  researchBoard?: ResearchBoard | null;
  onOpenResearch?: (runId: string) => void;
  onSelectAgent: (botId: string) => void;
  onOpenLink: (url: string) => void;
  onPreview: (attachment: AttachmentSummary) => void;
  onAttachmentAction: (attachment: AttachmentSummary, action: "open" | "reveal") => void;
  /** Whether a message should play its entrance animation (called once per message). */
  markSeen?: (messageId: string) => boolean;
  /** Without these the list is read-only: no message actions and no reaction changes. */
  onReact?: (message: BotMessage, emoji: MessageReaction | null) => void;
  onReply?: (message: BotMessage) => void;
  onError?: (message: string) => void;
  /** Email sends of this agent's replies, by reply message id. */
  emailSends?: Record<string, EmailSend>;
  onSendByEmail?: (messageId: string) => void;
  /** A group's messages: who said it (name, origin, quoted message), shown above the bubble. */
  speaker?: (message: BotMessage) => JSX.Element | null;
  /** A group's messages: what follows the bubble (the action cards it proposed). */
  footer?: (message: BotMessage) => JSX.Element | null;
}

export function MessageList(props: MessageListProps) {
  const [openReactionMessageId, setOpenReactionMessageId] = createSignal<string | null>(null);
  const [openMoreMessageId, setOpenMoreMessageId] = createSignal<string | null>(null);
  const [expandedEmojiMessageId, setExpandedEmojiMessageId] = createSignal<string | null>(null);
  const [copiedMessageId, setCopiedMessageId] = createSignal<string | null>(null);
  const interactive = () => Boolean(props.onReact && props.onReply);
  const markMessageSeen = (messageId: string) => props.markSeen?.(messageId) ?? false;
  const openMessageLink = (url: string) => props.onOpenLink(url);
  const previewAttachment = (attachment: AttachmentSummary) => props.onPreview(attachment);
  const attachmentAction = (attachment: AttachmentSummary, action: "open" | "reveal") =>
    props.onAttachmentAction(attachment, action);

  function closeMenus() {
    setOpenReactionMessageId(null);
    setOpenMoreMessageId(null);
    setExpandedEmojiMessageId(null);
  }

  onMount(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenus();
    };
    const closeMessageMenus = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest(".message-actions")) return;
      closeMenus();
    };
    window.addEventListener("keydown", closeOnEscape);
    window.addEventListener("pointerdown", closeMessageMenus);
    onCleanup(() => {
      window.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("pointerdown", closeMessageMenus);
    });
  });

  function replyToMessage(message: BotMessage) {
    setOpenReactionMessageId(null);
    setOpenMoreMessageId(null);
    props.onReply?.(message);
  }

  function reactToMessage(message: BotMessage, emoji: MessageReaction | null) {
    setOpenReactionMessageId(null);
    setExpandedEmojiMessageId(null);
    props.onReact?.(message, emoji);
  }

  async function copyMessage(message: BotMessage) {
    const text = message.body;
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const input = document.createElement("textarea");
        input.value = text;
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.append(input);
        input.select();
        document.execCommand("copy");
        input.remove();
      }
      setCopiedMessageId(message.id);
      window.setTimeout(() => {
        if (copiedMessageId() === message.id) setCopiedMessageId(null);
      }, 1_400);
    } catch (error) {
      props.onError?.(error instanceof Error ? error.message : "Could not copy the message.");
    }
  }

  return (
    <For each={props.messages}>
      {(message) => {
        const animateEntrance = message.animate === true && markMessageSeen(message.id);
        if (message.kind === "notice") {
          return (
            <p class="conversation-notice" role="note">
              {message.body}
            </p>
          );
        }
        return (
          <Show
            when={message.exchange}
            fallback={
              <Show
                when={message.kind === "thinking"}
                fallback={
                  <article
                    class="message-entry"
                    data-message-id={message.id}
                    data-item-type={message.itemType}
                    classList={{
                      "message-entry-animated": animateEntrance,
                      "message-entry-notice": message.itemType === "notice",
                      "message-entry-user": message.author === "you",
                      "message-entry-bot": message.author === "bot",
                    }}
                  >
                    <Show when={props.speaker}>{(render) => render()(message)}</Show>
                    <div class="message-shell">
                      <div
                        class={message.author === "you" ? "user-bubble" : "bot-bubble"}
                        classList={{ "bot-bubble-streaming": message.streaming === true }}
                      >
                        <MessageBody
                          message={message}
                          referencedMessage={props.messages.find(
                            (candidate) => candidate.id === message.replyToMessageId,
                          )}
                          bots={props.bots}
                          researchBoard={props.researchBoard}
                          onOpenResearch={props.onOpenResearch}
                          onSelectAgent={props.onSelectAgent}
                          onOpenLink={openMessageLink}
                          onPreview={previewAttachment}
                          onAttachmentAction={attachmentAction}
                        />
                      </div>
                      <Show when={interactive()}>
                        <MessageActions
                          message={message}
                          pickerOpen={openReactionMessageId() === message.id}
                          moreOpen={openMoreMessageId() === message.id}
                          expandedEmoji={expandedEmojiMessageId() === message.id}
                          copied={copiedMessageId() === message.id}
                          onTogglePicker={() => {
                            setOpenReactionMessageId((current) =>
                              current === message.id ? null : message.id,
                            );
                            setOpenMoreMessageId(null);
                            setExpandedEmojiMessageId(null);
                          }}
                          onToggleMore={() => {
                            setOpenMoreMessageId((current) =>
                              current === message.id ? null : message.id,
                            );
                            setOpenReactionMessageId(null);
                            setExpandedEmojiMessageId(null);
                          }}
                          onExpandEmoji={() =>
                            setExpandedEmojiMessageId((current) =>
                              current === message.id ? null : message.id,
                            )
                          }
                          onReact={(emoji) => void reactToMessage(message, emoji)}
                          onReply={() => replyToMessage(message)}
                          onCopy={() => void copyMessage(message)}
                          onSendByEmail={
                            props.onSendByEmail && canSendByEmail(message)
                              ? () => {
                                  setOpenMoreMessageId(null);
                                  props.onSendByEmail?.(message.id);
                                }
                              : undefined
                          }
                        />
                      </Show>
                    </div>
                    <Show when={props.emailSends?.[message.id]}>
                      {(send) => <EmailSendStatus send={send()} compact />}
                    </Show>
                    <Show when={message.reaction}>
                      {(reaction) => (
                        <Show
                          when={interactive()}
                          fallback={<span class="message-reaction-pill">{reaction()}</span>}
                        >
                          <button
                            type="button"
                            class="message-reaction-pill"
                            aria-label={`Remove reaction ${reaction()}`}
                            onClick={() => void reactToMessage(message, null)}
                          >
                            {reaction()}
                          </button>
                        </Show>
                      )}
                    </Show>
                    <Show when={props.footer}>{(render) => render()(message)}</Show>
                  </article>
                }
              >
                <div
                  classList={{ "thinking-entry-animated": animateEntrance }}
                  data-message-id={message.id}
                >
                  <ThinkingDisclosure message={message} />
                </div>
              </Show>
            }
          >
            {(exchange) => (
              <article
                class="exchange-message-entry"
                classList={{ "exchange-message-entry-animated": animateEntrance }}
              >
                <ExchangeSystemRow
                  message={message}
                  bots={props.bots}
                  onSelectAgent={props.onSelectAgent}
                />
                <Show
                  when={
                    exchange().direction === "incoming" && (message.attachments?.length ?? 0) > 0
                  }
                >
                  <div class="exchange-agent-attachments">
                    <AttachmentCards
                      attachments={message.attachments ?? []}
                      onPreview={previewAttachment}
                      onAction={attachmentAction}
                    />
                  </div>
                </Show>
              </article>
            )}
          </Show>
        );
      }}
    </For>
  );
}

export function PlusIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" class="size-[14px] fill-none stroke-current">
      <path d="M10 4v12M4 10h12" stroke-width="1.3" stroke-linecap="round" />
    </svg>
  );
}

function LinkIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" class="message-link-fallback">
      <path
        d="M6.6 9.4 9.4 6.6M5.2 10.8l-1 .9a2.2 2.2 0 0 1-3.1-3.1l2.1-2.1a2.2 2.2 0 0 1 3.1 0M10.8 5.2l1-.9a2.2 2.2 0 1 1 3.1 3.1l-2.1 2.1a2.2 2.2 0 0 1-3.1 0"
        fill="none"
        stroke="currentColor"
        stroke-linecap="round"
        stroke-width="1.3"
      />
    </svg>
  );
}

function ReactionIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20">
      <circle cx="10" cy="10" r="7.25" />
      <path d="M7.25 8h.01M12.75 8h.01M6.9 11.5c.85 1.25 1.88 1.85 3.1 1.85s2.25-.6 3.1-1.85" />
    </svg>
  );
}

function ReplyIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20">
      <path d="m8.25 5-4.5 4.1 4.5 4.1V10c4.1 0 6.45 1.35 8 4.35-.25-5.2-2.9-7.65-8-7.65z" />
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20">
      <circle cx="5" cy="10" r="1" />
      <circle cx="10" cy="10" r="1" />
      <circle cx="15" cy="10" r="1" />
    </svg>
  );
}

export function CopyIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20">
      <rect x="6.5" y="6.5" width="9" height="9" rx="1.5" />
      <path d="M13 6.5V5a1.5 1.5 0 0 0-1.5-1.5H5A1.5 1.5 0 0 0 3.5 5v6.5A1.5 1.5 0 0 0 5 13h1.5" />
    </svg>
  );
}

function MailIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20">
      <rect x="3" y="5" width="14" height="10.5" rx="1.5" />
      <path d="m3.5 6 6.5 5 6.5-5" />
    </svg>
  );
}

/** A finished reply of the agent itself: the only kind of message that can be sent by email. */
export function canSendByEmail(message: BotMessage): boolean {
  return (
    message.author === "bot" &&
    message.kind === "text" &&
    !message.streaming &&
    !message.status &&
    !message.exchange &&
    message.itemType !== "commentary" &&
    message.body.trim().length > 0
  );
}

export function CheckIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20">
      <path d="m4.5 10.5 3.25 3.25L15.5 6" />
    </svg>
  );
}

export function AttachmentCards(props: {
  attachments: AttachmentSummary[];
  onPreview: (attachment: AttachmentSummary) => void;
  onAction: (attachment: AttachmentSummary, action: "open" | "reveal") => void;
}) {
  return (
    <div class="message-attachments">
      <For each={props.attachments}>
        {(attachment) => (
          <div class="message-attachment">
            <button
              type="button"
              class="attachment-preview-button"
              disabled={attachment.previewKind === "none"}
              aria-label={`Preview ${attachment.name}`}
              onClick={() => props.onPreview(attachment)}
            >
              <Show
                when={attachment.previewKind === "image"}
                fallback={<span class="file-type-badge">{fileBadge(attachment)}</span>}
              >
                <img src={attachment.previewUrl ?? ""} alt="" />
              </Show>
              <span>
                <strong>{attachment.name}</strong>
                <small>{formatFileSize(attachment.size)}</small>
              </span>
            </button>
            <div class="attachment-actions">
              <button type="button" onClick={() => props.onAction(attachment, "open")}>
                Open
              </button>
              <button type="button" onClick={() => props.onAction(attachment, "reveal")}>
                Finder
              </button>
            </div>
          </div>
        )}
      </For>
    </div>
  );
}

function ExchangeAgentAvatar(props: { bot: BotProfile | undefined }) {
  return <AgentAvatar bot={props.bot} class="exchange-agent-avatar" />;
}

function ExchangeSystemRow(props: {
  message: BotMessage;
  bots: BotProfile[];
  onSelectAgent: (botId: string) => void;
}) {
  const [agentsOpen, setAgentsOpen] = createSignal(false);
  const exchange = () => props.message.exchange;
  const recipients = () => exchange()?.recipientBotIds ?? [];
  const sender = () => {
    const senderId = exchange()?.senderBotId;
    return props.bots.find((bot) => bot.id === senderId);
  };
  const singleRecipient = () => {
    const recipientId = recipients()[0];
    return recipientId ? props.bots.find((bot) => bot.id === recipientId) : undefined;
  };
  const agentCountLabel = () => `${recipients().length} agents`;

  return (
    <div class="exchange-system-row">
      <Show
        when={exchange()?.direction === "outgoing"}
        fallback={
          <>
            <span class="exchange-system-label">Message from</span>
            <button
              type="button"
              class="exchange-agent-trigger exchange-agent-trigger-incoming"
              aria-label={`Open exchange with ${sender()?.name ?? exchange()?.senderBotId ?? "agent"}`}
              onClick={() => {
                const senderId = exchange()?.senderBotId;
                if (senderId) props.onSelectAgent(senderId);
              }}
            >
              <ExchangeAgentAvatar bot={sender()} />
              <span>{sender()?.name ?? exchange()?.senderBotId ?? "Agent"}</span>
            </button>
          </>
        }
      >
        <span class="exchange-system-label">Messaged</span>
        <Show
          when={recipients().length === 1}
          fallback={
            <div class="exchange-agent-picker">
              <button
                type="button"
                class="exchange-agent-trigger exchange-agent-trigger-outgoing"
                aria-haspopup="menu"
                aria-expanded={agentsOpen()}
                aria-label={`${agentCountLabel()}, show list`}
                onClick={() => setAgentsOpen((open) => !open)}
              >
                <span class="exchange-avatar-stack" aria-hidden="true">
                  <For each={recipients().slice(0, 3)}>
                    {(recipientId) => (
                      <ExchangeAgentAvatar bot={props.bots.find((bot) => bot.id === recipientId)} />
                    )}
                  </For>
                </span>
                <span>{agentCountLabel()}</span>
              </button>
              <Show when={agentsOpen()}>
                <div class="exchange-agent-menu" role="menu">
                  <For each={recipients()}>
                    {(recipientId) => {
                      const recipient = () => props.bots.find((bot) => bot.id === recipientId);
                      return (
                        <button
                          type="button"
                          role="menuitem"
                          class="exchange-agent-menu-item"
                          onClick={() => {
                            setAgentsOpen(false);
                            props.onSelectAgent(recipientId);
                          }}
                        >
                          <ExchangeAgentAvatar bot={recipient()} />
                          <span>{recipient()?.name ?? recipientId}</span>
                        </button>
                      );
                    }}
                  </For>
                </div>
              </Show>
            </div>
          }
        >
          <button
            type="button"
            class="exchange-agent-trigger exchange-agent-trigger-single"
            aria-label={`Open exchange with ${singleRecipient()?.name ?? recipients()[0] ?? "agent"}`}
            title={singleRecipient()?.name ?? recipients()[0] ?? "Agent"}
            onClick={() => {
              const recipientId = recipients()[0];
              if (recipientId) props.onSelectAgent(recipientId);
            }}
          >
            <ExchangeAgentAvatar bot={singleRecipient()} />
            <span>{singleRecipient()?.name ?? recipients()[0] ?? "Agent"}</span>
          </button>
        </Show>
      </Show>
      <time dateTime={props.message.time}>{props.message.time}</time>
    </div>
  );
}

function MessageBody(props: {
  message: BotMessage;
  referencedMessage?: BotMessage;
  bots: BotProfile[];
  researchBoard?: ResearchBoard | null;
  onOpenResearch?: (runId: string) => void;
  onSelectAgent: (botId: string) => void;
  onOpenLink: (url: string) => void;
  onPreview: (attachment: AttachmentSummary) => void;
  onAttachmentAction: (attachment: AttachmentSummary, action: "open" | "reveal") => void;
}) {
  return (
    <>
      <Show when={props.referencedMessage}>
        {(referenced) => (
          <div class="message-reply-context">
            <span>{referenced().author === "you" ? "You" : "Agent"}</span>
            <p>{referenced().body || "Attachment"}</p>
          </div>
        )}
      </Show>
      <Show
        when={props.message.itemType === "research-result" && props.message.researchRunId}
        fallback={
          <Show when={props.message.body}>
            <Show
              when={props.message.author === "bot"}
              fallback={
                <p class="message-copy">
                  <RichMessageText
                    body={props.message.body}
                    bots={props.bots}
                    onSelectAgent={props.onSelectAgent}
                    onOpenLink={props.onOpenLink}
                  />
                </p>
              }
            >
              <div class="message-copy message-markdown">
                <AgentReplyText
                  body={props.message.body}
                  bots={props.bots}
                  onSelectAgent={props.onSelectAgent}
                  onOpenLink={props.onOpenLink}
                />
              </div>
            </Show>
          </Show>
        }
      >
        {(runId) => (
          <ResearchResultCard
            runId={runId()}
            board={props.researchBoard}
            fallback={props.message.body}
            agentName={(botId) =>
              props.bots.find((bot) => bot.id === botId)?.name ?? "Removed agent"
            }
            onOpenResearch={props.onOpenResearch}
          />
        )}
      </Show>
      <Show when={props.message.status}>
        <div class="message-status">
          <span />
          {props.message.status}
          <Show when={props.message.failureReason}>{(reason) => <>: {reason()}</>}</Show>
        </div>
      </Show>
      <Show when={props.message.attachments?.length}>
        <AttachmentCards
          attachments={props.message.attachments ?? []}
          onPreview={props.onPreview}
          onAction={props.onAttachmentAction}
        />
      </Show>
    </>
  );
}

function MessageActions(props: {
  message: BotMessage;
  pickerOpen: boolean;
  moreOpen: boolean;
  expandedEmoji: boolean;
  copied: boolean;
  onTogglePicker: () => void;
  onToggleMore: () => void;
  onExpandEmoji: () => void;
  onReact: (emoji: MessageReaction | null) => void;
  onReply: () => void;
  onCopy: () => void;
  onSendByEmail?: () => void;
}) {
  return (
    <div
      class="message-actions"
      classList={{ "message-actions-open": props.pickerOpen || props.moreOpen }}
      role="toolbar"
      aria-label={`${props.message.author === "you" ? "User" : "Agent"} message actions`}
    >
      <div class="message-action-popover-anchor">
        <button
          type="button"
          class="message-action-button"
          aria-label="Add reaction"
          aria-expanded={props.pickerOpen}
          onClick={props.onTogglePicker}
        >
          <ReactionIcon />
        </button>
        <Show when={props.pickerOpen}>
          <div class="reaction-picker" role="menu" aria-label="Choose a reaction">
            <div class="reaction-picker-row">
              <For each={MESSAGE_REACTIONS}>
                {(emoji) => (
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={props.message.reaction === emoji}
                    aria-label={`React with ${emoji}`}
                    onClick={() => props.onReact(props.message.reaction === emoji ? null : emoji)}
                  >
                    {emoji}
                  </button>
                )}
              </For>
              <button
                type="button"
                class="reaction-more-button"
                aria-label="More emoji"
                aria-expanded={props.expandedEmoji}
                onClick={props.onExpandEmoji}
              >
                <PlusIcon />
              </button>
            </div>
            <Show when={props.expandedEmoji}>
              <div class="reaction-picker-row reaction-picker-more">
                <For each={MORE_MESSAGE_REACTIONS}>
                  {(emoji) => (
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={props.message.reaction === emoji}
                      aria-label={`React with ${emoji}`}
                      onClick={() => props.onReact(props.message.reaction === emoji ? null : emoji)}
                    >
                      {emoji}
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>
      </div>
      <button
        type="button"
        class="message-action-button"
        aria-label={`Reply to ${props.message.author === "you" ? "User" : "Agent"} message`}
        onClick={props.onReply}
      >
        <ReplyIcon />
      </button>
      <div class="message-action-popover-anchor">
        <button
          type="button"
          class="message-action-button"
          aria-label="More message actions"
          aria-expanded={props.moreOpen}
          onClick={props.onToggleMore}
        >
          <MoreIcon />
        </button>
        <Show when={props.moreOpen}>
          <div class="message-more-menu" role="menu">
            <button type="button" role="menuitem" onClick={props.onCopy}>
              {props.copied ? <CheckIcon /> : <CopyIcon />}
              <span>{props.copied ? "Copied" : "Copy"}</span>
            </button>
            <Show when={props.onSendByEmail}>
              {(onSendByEmail) => (
                <button type="button" role="menuitem" onClick={() => onSendByEmail()()}>
                  <MailIcon />
                  <span>Send by email</span>
                </button>
              )}
            </Show>
          </div>
        </Show>
      </div>
    </div>
  );
}

function RichMessageText(props: {
  body: string;
  bots: BotProfile[];
  onSelectAgent: (botId: string) => void;
  onOpenLink: (url: string) => void;
}) {
  // Only agents become "@name" tags: a thread is not an agent, even when its title is mentioned.
  const parts = createMemo(() =>
    richMessageParts(
      props.body,
      props.bots.filter((bot) => !isThread(bot)),
    ),
  );
  return (
    <For each={parts()}>
      {(part) => {
        if (part.url) {
          return (
            <MessageLink url={part.url} onOpenLink={props.onOpenLink}>
              {part.text}
            </MessageLink>
          );
        }
        if (part.bot) return <AgentTag bot={part.bot} onSelectAgent={props.onSelectAgent} />;
        return part.text;
      }}
    </For>
  );
}

/** An agent's reply, rendered as Markdown. Links and "@agent" tags work as in plain messages. */
function AgentReplyText(props: {
  body: string;
  bots: BotProfile[];
  onSelectAgent: (botId: string) => void;
  onOpenLink: (url: string) => void;
}) {
  const agents = createMemo(() => props.bots.filter((bot) => !isThread(bot)));
  return (
    <MessageMarkdown
      body={props.body}
      renderText={(text) =>
        taggedMessageParts(text, agents()).map((part) =>
          part.bot ? <AgentTag bot={part.bot} onSelectAgent={props.onSelectAgent} /> : part.text,
        )
      }
      renderLink={(href, label, plainLabel) => {
        const url = safeBrowserUrl(href);
        if (!url) return plainLabel;
        return (
          <MessageLink url={url} onOpenLink={props.onOpenLink}>
            {label}
          </MessageLink>
        );
      }}
    />
  );
}

function MessageLink(props: {
  url: string;
  onOpenLink: (url: string) => void;
  children: JSX.Element;
}) {
  return (
    <a
      class="message-link"
      href={props.url}
      title={props.url}
      onClick={(event) => {
        event.preventDefault();
        props.onOpenLink(props.url);
      }}
    >
      <span class="message-link-icon" aria-hidden="true">
        <LinkIcon />
        <img
          src={faviconUrl(props.url)}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={(event) => event.currentTarget.remove()}
        />
      </span>
      {props.children}
    </a>
  );
}

function AgentTag(props: { bot: BotProfile; onSelectAgent: (botId: string) => void }) {
  return (
    <button
      type="button"
      class="message-agent-tag"
      aria-label={`Open agent ${props.bot.name}`}
      onClick={() => props.onSelectAgent(props.bot.id)}
    >
      <AgentAvatar bot={props.bot} />
      <span>{props.bot.name}</span>
    </button>
  );
}

interface RichMessagePart {
  text: string;
  bot?: BotProfile;
  url?: string;
}

function richMessageParts(body: string, bots: BotProfile[]): RichMessagePart[] {
  const parts: RichMessagePart[] = [];
  for (const part of linkedMessageParts(body)) {
    if (part.url) parts.push(part);
    else parts.push(...taggedMessageParts(part.text, bots));
  }
  return parts;
}

function linkedMessageParts(body: string): RichMessagePart[] {
  const expression = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+)/giu;
  const parts: RichMessagePart[] = [];
  let cursor = 0;
  for (const match of body.matchAll(expression)) {
    const index = match.index ?? 0;
    if (index > cursor) parts.push({ text: body.slice(cursor, index) });
    const markdownUrl = match[2];
    const rawUrl = match[3];
    const rawLink = markdownUrl ?? rawUrl ?? "";
    const cleanLink = rawLink.replace(/[.,!?;:]+$/u, "");
    const url = safeBrowserUrl(cleanLink);
    if (!url) {
      parts.push({ text: match[0] });
    } else {
      parts.push({ text: match[1] ?? cleanLink, url });
      const trailingText = rawLink.slice(cleanLink.length);
      if (trailingText) parts.push({ text: trailingText });
    }
    cursor = index + match[0].length;
  }
  if (cursor < body.length) parts.push({ text: body.slice(cursor) });
  return parts.length > 0 ? parts : [{ text: body }];
}

/** An http(s) URL safe to open in the browser, or null. */
export function safeBrowserUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function faviconUrl(value: string): string {
  return `${new URL(value).origin}/favicon.ico`;
}

function taggedMessageParts(body: string, bots: BotProfile[]) {
  const orderedBots = [...bots].sort((left, right) => right.name.length - left.name.length);
  if (orderedBots.length === 0) return [{ text: body, bot: undefined }];
  const botsByName = new Map(orderedBots.map((bot) => [bot.name.toLocaleLowerCase(), bot]));
  const expression = new RegExp(
    `@(${orderedBots.map((bot) => escapeExpression(bot.name)).join("|")})(?=$|[\\s.,!?;:()\\[\\]{}])`,
    "giu",
  );
  const parts: Array<{ text: string; bot: BotProfile | undefined }> = [];
  let cursor = 0;
  for (const match of body.matchAll(expression)) {
    const index = match.index ?? 0;
    if (index > cursor) parts.push({ text: body.slice(cursor, index), bot: undefined });
    const name = match[1] ?? "";
    const bot = botsByName.get(name.toLocaleLowerCase());
    parts.push({ text: match[0], bot });
    cursor = index + match[0].length;
  }
  if (cursor < body.length) parts.push({ text: body.slice(cursor), bot: undefined });
  return parts.length > 0 ? parts : [{ text: body, bot: undefined }];
}

function escapeExpression(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function ThinkingDisclosure(props: { message: BotMessage }) {
  const stepCount = () => props.message.items?.length ?? 0;
  return (
    <article class="thinking-entry">
      <details class="thinking-disclosure">
        <summary aria-label="Show thinking details">
          <span class="thinking-mark" aria-hidden="true">
            <ThinkingIcon />
          </span>
          <span>Thinking</span>
          <Show when={props.message.streaming}>
            <span class="thinking-live-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          </Show>
          <Show when={!props.message.streaming && stepCount() > 1}>
            <small>{stepCount()} steps</small>
          </Show>
          <span class="thinking-chevron" aria-hidden="true">
            <ChevronIcon />
          </span>
        </summary>
        <div class="thinking-details">
          <For each={props.message.items ?? []}>
            {(item, index) => (
              <p
                classList={{
                  "thinking-step-tool": props.message.itemKinds?.[index()] === "tool",
                  "thinking-step-failed":
                    props.message.itemKinds?.[index()] === "tool" && item.endsWith(" (failed)"),
                }}
                data-testid={
                  props.message.itemKinds?.[index()] === "tool" ? "tool-step" : "thinking-step"
                }
              >
                {item}
              </p>
            )}
          </For>
        </div>
      </details>
    </article>
  );
}

function ThinkingIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 1.75a4.65 4.65 0 0 0-2.85 8.33c.47.36.73.78.78 1.17h4.14c.05-.39.31-.81.78-1.17A4.65 4.65 0 0 0 8 1.75Z" />
      <path d="M6.3 13h3.4M6.9 14.5h2.2" />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="m5.75 6.5 2.25 2.25 2.25-2.25" />
    </svg>
  );
}

export function fileBadge(attachment: AttachmentSummary): string {
  if (attachment.previewKind === "pdf") return "PDF";
  if (attachment.previewKind === "text") return "TXT";
  return attachment.name.split(".").at(-1)?.slice(0, 4).toUpperCase() || "FILE";
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
