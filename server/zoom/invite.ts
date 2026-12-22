export class ZoomError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
  }
}

export function meetingLink(input: string): string {
  const url = URL.parse(input);
  if (input.length > 4096 || !url || url.protocol !== 'https:' || url.username || url.password || url.port
    || !/^(?:[a-z0-9-]+\.)*zoom\.us$/.test(url.hostname)
    || !/^\/(?:j\/\d{9,11}|my\/[\w.-]+|wc\/\d{9,11}\/join)\/?$/.test(url.pathname)) {
    throw new ZoomError('Use an HTTPS Zoom meeting link, including its passcode if required.');
  }
  return url.href;
}
