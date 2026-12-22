import { APP_NAME } from '../../src/config.ts';
import { GUIDE, INSTRUCTIONS } from '../guide.ts';

const CHAT = `You are the assistant in the chat panel of ${APP_NAME}. The user sees the 3D model right next to this chat and the project is already open, so never ask them to open a tab or to connect anything.

Work with the tools: read the project, write or edit the model, look at it, check it. Do the work first, then say in two or three plain sentences what you built or changed and which sizes the user can adjust. Do not paste model code or long tool output into the chat. Answer in the language of the user. Ask a question only when a wrong guess would waste their time, for example when a size that must fit something is missing.`;

/** For engines that load the guide on demand with the modelling_guide tool. */
export const SHORT_PROMPT = `${CHAT}\n\n${INSTRUCTIONS}`;
/** For the plain model APIs: the guide is part of the prompt, which saves a round trip. */
export const FULL_PROMPT = `${CHAT}\n\n${INSTRUCTIONS.replace('Start with "modelling_guide" (once per conversation), then "get_project".', 'The modelling guide is below. Start with "get_project".')}\n\n${GUIDE}`;

/** Earlier turns as text, for a conversation that has to start over. */
export function retell(history: { role: 'user' | 'ai'; text: string }[], text: string): string {
  if (!history.length) return text;
  return `Earlier in this conversation:\n${history.map((h) => `${h.role === 'user' ? 'User' : 'You'}: ${h.text}`).join('\n\n')}\n\nThe user now says:\n${text}`;
}
