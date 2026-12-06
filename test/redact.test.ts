import { describe, expect, test } from "bun:test";
import { redactSecrets } from "../src/redact";

// Build fake keys from parts so repository secret scanning does not treat the
// test fixtures as real credentials.
const fake = (...parts: string[]) => parts.join("");

describe("redactSecrets", () => {
  test("masks provider keys and webhooks", () => {
    const openaiBody = "abcdefghijklmnopqrstuvwxyz012345";
    const githubBody = "abcdefghijklmnopqrstuvwxyz";
    const awsBody = "IOSFODNN7EXAMPLE";
    const googleBody = "SyA1234567890abcdefghijklmnopqrstuv";
    const webhookBody = "abcdefghijklmnop";

    const input = [
      `OPENAI=${fake("sk-", openaiBody)}`,
      `GH=${fake("ghp_", githubBody)}`,
      `AWS=${fake("AKIA", awsBody)}`,
      `SLACK=https://hooks.slack.com/services/${fake("T000/B000/", webhookBody)}`,
      `DISCORD=https://discord.com/api/webhooks/${fake("123456789/", webhookBody)}`,
      `GOOGLE=${fake("AIza", googleBody)}`,
    ].join("\n");

    const out = redactSecrets(input);
    expect(out).not.toContain(openaiBody);
    expect(out).not.toContain(githubBody);
    expect(out).not.toContain(awsBody);
    expect(out).not.toContain("hooks.slack.com/services/T000");
    expect(out).not.toContain("/api/webhooks/123456789");
    expect(out).not.toContain(googleBody);
  });

  test("masks compound env keys and bearer headers", () => {
    const awsSecret = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
    const apiKey = "super-secret-value";
    const bearer = "abc.def.ghi";

    const out = redactSecrets(
      [
        `AWS_SECRET_ACCESS_KEY=${awsSecret}`,
        `MY_API_KEY=${apiKey}`,
        `Authorization: Bearer ${bearer}`,
      ].join("\n"),
    );

    expect(out).toContain("AWS_SECRET_ACCESS_KEY=***");
    expect(out).toContain("MY_API_KEY=***");
    expect(out).toContain("Authorization: Bearer ***");
    expect(out).not.toContain(awsSecret);
    expect(out).not.toContain(bearer);
  });

  test("masks lowercase assignments without touching ordinary text", () => {
    const out = redactSecrets("password=hunter2\nthis is a normal sentence");
    expect(out).toContain("password=***");
    expect(out).toContain("normal sentence");
  });

  test("masks JWTs, private keys, and credentials in URLs", () => {
    const jwt = fake(
      "eyJhbGciOiJIUzI1NiJ9.",
      "eyJzdWIiOiIxMjM0NTY3ODkwIn0.",
      "c2lnbmF0dXJlLXBhcnQtMTIzNDU2",
    );
    const privateKeyBody = fake("b3BlbnNzaC1rZXktdjEAAAAABG5vbmU", "AAAAE2VjZHNhLXNoYTItbmlzdHAyNTY");
    const privateKey = [
      "-----BEGIN OPENSSH PRIVATE KEY-----",
      privateKeyBody,
      "-----END OPENSSH PRIVATE KEY-----",
    ].join("\n");
    const databasePassword = fake("s3cr3t", "-value");
    const gitToken = fake("deploy", "-token");
    const sshPassword = fake("ssh", "-secret");

    const out = redactSecrets(
      [
        `TOKEN=${jwt}`,
        privateKey,
        `DATABASE_URL=postgres://app:${databasePassword}@db.example.com:5432/app`,
        `REPO=git+https://bot:${gitToken}@git.example.com/team/repo`,
        `SSH=ssh://deploy:${sshPassword}@host.example.com/repo`,
      ].join("\n"),
    );

    expect(out).not.toContain(jwt);
    expect(out).not.toContain(privateKeyBody);
    expect(out).not.toContain(databasePassword);
    expect(out).not.toContain(gitToken);
    expect(out).not.toContain(sshPassword);
    expect(out).toContain("postgres://app:***@db.example.com:5432/app");
    expect(out).toContain("git+https://bot:***@git.example.com/team/repo");
    expect(out).toContain("ssh://deploy:***@host.example.com/repo");
    expect(out).toContain("[private key redacted]");
  });

  test("masks Basic and Token authorization headers", () => {
    const out = redactSecrets(
      [
        "Authorization: Basic dXNlcjpwYXNz",
        "Authorization: Token abc.def.ghi",
        "Authorization: AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20261203/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-date, Signature=deadbeefcafe",
      ].join("\n"),
    );

    expect(out).toContain("Authorization: Basic ***");
    expect(out).toContain("Authorization: Token ***");
    expect(out).toContain("Authorization: AWS4-HMAC-SHA256 ***");
    expect(out).not.toContain("dXNlcjpwYXNz");
    expect(out).not.toContain("abc.def.ghi");
    expect(out).not.toContain("Credential=AKIAEXAMPLE");
    expect(out).not.toContain("SignedHeaders");
    expect(out).not.toContain("deadbeefcafe");
  });

  test("masks OpenPGP private key blocks", () => {
    const body = fake("lQOYBF", "8pQ1TfA");
    const block = [
      "-----BEGIN PGP PRIVATE KEY BLOCK-----",
      body,
      "-----END PGP PRIVATE KEY BLOCK-----",
    ].join("\n");

    const out = redactSecrets(block);
    expect(out).toBe("[private key redacted]");
    expect(out).not.toContain(body);
  });

  test("masks Authorization inside JSON", () => {
    const token = "Bearer abc.def.ghi123456";
    const out = redactSecrets(`{"Authorization":"${token}","other":1}`);
    expect(out).not.toContain("abc.def.ghi123456");
    expect(out).toContain('"Authorization":"***"');
  });

  test("preserves public keys and identifiers that are not complete JWTs", () => {
    const publicKey = [
      "-----BEGIN PUBLIC KEY-----",
      fake("MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE", "public-key-material"),
      "-----END PUBLIC KEY-----",
    ].join("\n");
    const incompleteJwt = "reference=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0";
    const input = `${publicKey}\n${incompleteJwt}`;

    expect(redactSecrets(input)).toBe(input);
  });
});
