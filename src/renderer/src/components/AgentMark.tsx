import { type BotAvatarShape, DEFAULT_AVATAR_SHAPE } from "../../../shared/ipc";

const CIRCLE = "M49 4C72 3 92 19 96 43C101 70 82 93 55 97C28 100 5 82 4 56C3 31 23 7 49 4Z";
const CLOUD =
  "M23 33C29 17 47 10 62 18C77 15 91 26 91 42C101 54 96 72 84 78C79 92 61 97 49 89C34 97 16 89 14 74C1 66 2 47 15 40C16 37 19 35 23 33Z";

/** Built-in silhouettes, used when the Bastion avatar pack was not prepared at build time. */
const SILHOUETTES: Record<BotAvatarShape, string> = {
  cercle: CIRCLE,
  galet: "M50 7C75 7 94 24 94 50S76 94 50 94 6 77 6 51 25 7 50 7Z",
  squircle: "M25 6H75C87 6 94 13 94 25V75C94 87 87 94 75 94H25C13 94 6 87 6 75V25C6 13 13 6 25 6Z",
  capsule: "M31 4H69C84 4 92 13 92 28V72C92 87 84 96 69 96H31C16 96 8 87 8 72V28C8 13 16 4 31 4Z",
  triangle: "M46 9C48 5 52 5 54 9L94 79C97 85 94 91 88 93C66 99 34 99 12 93C6 91 3 85 6 79L46 9Z",
  hexagone: "M26 5H74L96 27V73L74 95H26L4 73V27L26 5Z",
  nuage: CLOUD,
  carre: "M13 8H87C90 8 92 10 92 13V87C92 90 90 92 87 92H13C10 92 8 90 8 87V13C8 10 10 8 13 8Z",
  losange:
    "M44 6C47 3 53 3 56 6L94 44C97 47 97 53 94 56L56 94C53 97 47 97 44 94L6 56C3 53 3 47 6 44Z",
  pentagone:
    "M45 6C48 4 52 4 55 6L93 34C96 36 97 40 96 43L82 89C81 92 78 94 75 94H25C22 94 19 92 18 89L4 43C3 40 4 36 7 34Z",
  fantome: "M50 3C58 18 82 35 91 56C101 80 84 96 50 96S-1 80 9 56C18 35 42 18 50 3Z",
  meduse:
    "M8 56C8 28 27 8 50 8S92 28 92 56C92 62 88 64 84 62C80 72 74 72 70 64C66 74 58 74 54 66C50 74 42 74 38 66C34 74 26 72 24 64C20 72 12 70 14 62C10 64 8 61 8 56Z",
  poulpe:
    "M50 6C74 6 90 22 90 46C90 58 86 66 80 72L88 92H72L64 80L56 94H44L36 80L28 92H12L20 72C14 66 10 58 10 46C10 22 26 6 50 6Z",
};

export function AgentMark(props: { shape?: BotAvatarShape }) {
  return (
    <svg aria-hidden="true" class="agent-mark" viewBox="0 0 100 100">
      <path class="agent-mark__head" d={SILHOUETTES[props.shape ?? DEFAULT_AVATAR_SHAPE]} />
      <path class="agent-mark__face" d="M34 31c4 4 6 8 7 13M58 28c4 4 6 8 7 13" />
    </svg>
  );
}
