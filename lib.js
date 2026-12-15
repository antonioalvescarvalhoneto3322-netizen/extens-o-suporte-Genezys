// Versão em módulo da lógica compartilhada (a implementação fica em lib-core.js).
import './lib-core.js';

export const {
  REGIONS,
  DEFAULT_TEMPLATE,
  DEFAULT_CONFIG,
  FRESH_WINDOW_MS,
  KNOWN_VARIABLES,
  greetingFor,
  firstName,
  renderTemplate,
  usesAgentName,
  unknownVariables,
  findCustomerName,
  analyzeConversation,
  isFresh,
} = globalThis.SaudacaoLib;
