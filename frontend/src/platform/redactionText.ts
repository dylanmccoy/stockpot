/** What the server removed from text before it leaves, by the kind it reports. */
export const REMOVED: Record<string, string> = {
  email: "email address",
  phone: "phone number",
  secret_assignment: "password or key",
  bearer_token: "access token",
  credential_url: "password in a link",
  secret_query: "key in a link",
  private_key: "private key",
  identifier: "ID",
  token: "session or access token",
  username: "username",
};
