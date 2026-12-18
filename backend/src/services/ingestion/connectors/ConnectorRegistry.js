/**
 * Extensible connector architecture for external support & knowledge-base platforms.
 * No scraping is performed. External connectors require authorized API credentials.
 */
export class BaseConnector {
  constructor(id, displayName) {
    this.id = id;
    this.displayName = displayName;
  }

  getMetadata() {
    return {
      id: this.id,
      displayName: this.displayName,
      configured: false,
      supportsTickets: false,
      supportsArticles: false,
      statusMessage: 'Not implemented',
    };
  }

  async fetchTickets() {
    throw new Error(`${this.displayName} ticket connector is not configured.`);
  }

  async fetchArticles() {
    throw new Error(`${this.displayName} knowledge-base connector is not configured.`);
  }
}

export class CsvJsonConnector extends BaseConnector {
  constructor() {
    super('csv_json', 'CSV / JSON File Import');
  }

  getMetadata() {
    return {
      id: this.id,
      displayName: this.displayName,
      configured: true,
      supportsTickets: true,
      supportsArticles: true,
      statusMessage: 'Active via manual CSV/JSON upload and validation pipeline',
    };
  }
}

export class ZendeskConnector extends BaseConnector {
  constructor(credentials = {}) {
    super('zendesk', 'Zendesk Support & Guide');
    this.credentials = credentials;
  }

  getMetadata() {
    const configured = Boolean(this.credentials?.subdomain && this.credentials?.apiToken);
    return {
      id: this.id,
      displayName: this.displayName,
      configured,
      supportsTickets: true,
      supportsArticles: true,
      statusMessage: configured
        ? 'Credentials provided (ready for authorized sync)'
        : 'Requires authorized Zendesk subdomain, email, and API token',
    };
  }
}

export class FreshdeskConnector extends BaseConnector {
  constructor(credentials = {}) {
    super('freshdesk', 'Freshdesk');
    this.credentials = credentials;
  }

  getMetadata() {
    const configured = Boolean(this.credentials?.domain && this.credentials?.apiKey);
    return {
      id: this.id,
      displayName: this.displayName,
      configured,
      supportsTickets: true,
      supportsArticles: true,
      statusMessage: configured
        ? 'Credentials provided (ready for authorized sync)'
        : 'Requires authorized Freshdesk domain and API key',
    };
  }
}

export class IntercomConnector extends BaseConnector {
  constructor(credentials = {}) {
    super('intercom', 'Intercom Help Center');
    this.credentials = credentials;
  }

  getMetadata() {
    const configured = Boolean(this.credentials?.accessToken);
    return {
      id: this.id,
      displayName: this.displayName,
      configured,
      supportsTickets: true,
      supportsArticles: true,
      statusMessage: configured
        ? 'Credentials provided (ready for authorized sync)'
        : 'Requires authorized Intercom OAuth access token',
    };
  }
}

export function listAvailableConnectors() {
  return [
    new CsvJsonConnector().getMetadata(),
    new ZendeskConnector().getMetadata(),
    new FreshdeskConnector().getMetadata(),
    new IntercomConnector().getMetadata(),
  ];
}
