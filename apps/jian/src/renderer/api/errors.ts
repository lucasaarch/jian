export class GatewayHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GatewayHttpError';
  }
}

export class LocalGatewayUnavailableError extends GatewayHttpError {
  constructor() {
    super(503, 'The local gateway is unavailable.');
  }
}
