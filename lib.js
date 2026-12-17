// Versão em módulo da lógica compartilhada (a implementação fica em lib-core.js).
import './lib-core.js';

export const {
  DEFAULT_TEMPLATE,
  DEFAULT_CONFIG,
  normalizeConfig,
  KNOWN_VARIABLES,
  greetingFor,
  firstName,
  renderTemplate,
  usesAgentName,
  unknownVariables,
  REPLIES_KEY,
  DEFAULT_REPLIES,
  MAX_REPLY_LEN,
  MAX_KEYWORDS,
  normalizeText,
  normalizeKeyword,
  parseKeywords,
  makeReply,
  normalizeRepliesStore,
  matchReplies,
  findReply,
} = globalThis.SaudacaoLib;
