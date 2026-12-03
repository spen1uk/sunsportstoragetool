/** Shared by the demo seed and the real first-time setup, so both create the same departments and neutral starter templates. */
export const DEPARTMENTS: [string, string, boolean][] = [['sales', 'Sales', false], ['service', 'Service', false], ['financing', 'Financing', true], ['storage', 'Storage', false], ['brokerage', 'Brokerage', false]];
/** Neutral starter templates: variables only, no prices/services/hours asserted. Managers edit these. */
export const STARTER_TEMPLATES: [string, string, string][] = [
    ['sales', 'First reply', 'Hi {{first_name}}, this is {{staff_name}} at {{business_name}}. Thanks for reaching out — how can I help?'],
    ['appointment', 'Visit confirmation', 'Hi {{first_name}}, confirming your visit with {{business_name}}. Directions: {{directions_link}}'],
    ['review_request', 'Review request', 'Hi {{first_name}}, thanks for working with {{business_name}}. If you have a moment, we would value your feedback: {{review_link}}'],
    ['general', 'Business hours', 'Our hours are: {{business_hours}}'],
  ];
