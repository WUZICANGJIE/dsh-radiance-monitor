// The two halves share a cancellable Typert namespace. No Session
// binding or command/run events: a monitoring read must never enter a chat log.
export const PACKAGE = 'dsh-radiance-monitor';
export const SERVICE = 'radianceMonitor';
export const DEFAULT_IP = '';
export const DEFAULT_PORT = 18089;
// Only canonical RFC 1918 literals. URL accepts shorthand, octal, and other
// forms that must not silently change where the credential is sent.
const octet = '(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])';
export const PRIVATE_IP = new RegExp(`^(?:10[.]${octet}|172[.](?:1[6-9]|2[0-9]|3[01])|192[.]168)[.]${octet}[.]${octet}$`);
export function monitorOrigin(ipAddress, port) {
  if (typeof ipAddress !== 'string' || !PRIVATE_IP.test(ipAddress) ||
      !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return `http://${ipAddress}:${port}`;
}

const PORT_DIGITS = /^[1-9][0-9]{0,4}$/;
export const KEY_PATTERN = /^[\x21-\x7e]+$/;

export function parseAddress(ipText, portText) {
  const ipAddress = ipText.trim(), digits = portText.trim();
  if (!PRIVATE_IP.test(ipAddress)) return {error: 'invalidIp'};
  if (!PORT_DIGITS.test(digits) || Number(digits) > 65535) return {error: 'invalidPort'};
  return {ipAddress, port: Number(digits)};
}
export const RANGES = [60, 300, 900, 3600];

function parseQuery(q) {
  const timestamp = n => n === null || (Number.isFinite(n) && n > 0);
  if (!q || typeof q !== 'object' || Array.isArray(q) || Object.keys(q).length !== 4 ||
      !RANGES.includes(q.range) || !timestamp(q.serviceSince) || !timestamp(q.modelSince) ||
      !(q.model === null || (typeof q.model === 'string' && q.model.length <= 256))) {
    throw new TypeError('Invalid history query');
  }
  return {range: q.range, model: q.model, serviceSince: q.serviceSince, modelSince: q.modelSince};
}

export const descriptor = {
  id: PACKAGE + ':history', service: SERVICE, namespace: SERVICE, method: 'history',
  invocation: {kind: 'direct'}, cancellation: {parameter: 'signal'},
  parameters: [{name: 'query', wire: 'query', source: 'json', codec: {
    mode: 'strict', typeSymbol: 'HistoryQuery', create: () => ({parse: parseQuery}),
  }}],
  result: {mode: 'src-json'},
};

function parseKeyInput(input) {
  const value = typeof input?.value === 'string' ? input.value.trim() : '';
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 4 ||
      typeof input.origin !== 'string' || !Number.isSafeInteger(input.revision) || !Number.isSafeInteger(input.generation) ||
      !KEY_PATTERN.test(value)) {
    throw new TypeError('Invalid credential request');
  }
  return {origin: input.origin, revision: input.revision, generation: input.generation, value};
}

export const keyDescriptors = [
  {...descriptor, id: PACKAGE + ':keyStatus', method: 'keyStatus', parameters: []},
  {...descriptor, id: PACKAGE + ':saveKey', method: 'saveKey', parameters: [
    {name: 'input', wire: 'input', source: 'json', codec: {
      mode: 'strict', typeSymbol: 'KeyInput', create: () => ({parse: parseKeyInput}),
    }},
  ]},
];
