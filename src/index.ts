#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import https from "https";
import http from "http";

// ============================================
// HTTP helper (same as SDK)
// ============================================

function apiRequest(
  method: string,
  path: string,
  apiKey: string,
  baseUrl: string,
  body?: any,
  timeout: number = 65000
): Promise<any> {
  return new Promise((resolve, reject) => {
    const url = `${baseUrl}${path}`;
    const parsed = new URL(url);
    const isHttps = parsed.protocol === "https:";
    const lib = isHttps ? https : http;

    const options: https.RequestOptions = {
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method,
      headers: {
        "X-API-Key": apiKey,
        "Content-Type": "application/json",
        "User-Agent": "sandmail-mcp/1.0.0",
      },
      timeout,
    };

    const req = lib.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try {
          const json = JSON.parse(data);
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(json.error || `HTTP ${res.statusCode}`));
          } else {
            resolve(json);
          }
        } catch {
          reject(new Error(`Invalid JSON: ${data.slice(0, 200)}`));
        }
      });
    });

    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("Request timed out"));
    });

    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

// ============================================
// MCP Server
// ============================================

const API_KEY = process.env.SANDMAIL_API_KEY || "";
const BASE_URL = process.env.SANDMAIL_API_URL || "https://api.sandmail.dev/v1";

const server = new Server(
  { name: "sandmail-mcp", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

// List available tools
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "create_inbox",
      description:
        "Create a temporary disposable email inbox. Returns an email address that can receive emails. Use this when you need to sign up for a service, verify an account, or receive a one-time code.",
      inputSchema: {
        type: "object" as const,
        properties: {
          domain: {
            type: "string",
            description: "Email domain (e.g. tempyx.com, flyymail.com, nobinbox.com). Optional.",
          },
          custom_local: {
            type: "string",
            description: "Custom local part before @ (e.g. 'mytest' → mytest@domain.com). Optional.",
          },
          ttl_hours: {
            type: "number",
            description: "Hours until inbox expires (default: 24). Set to 0 for permanent.",
          },
        },
      },
    },
    {
      name: "wait_for_otp",
      description:
        "Wait for an email to arrive and automatically extract the OTP/verification code. Blocks until an email with a code arrives or timeout is reached. This is the most useful tool for account verification flows.",
      inputSchema: {
        type: "object" as const,
        properties: {
          email: {
            type: "string",
            description: "The inbox email address to check for OTP",
          },
          timeout: {
            type: "number",
            description: "Max seconds to wait (1-60, default: 30)",
          },
        },
        required: ["email"],
      },
    },
    {
      name: "get_otp",
      description:
        "Extract OTP/verification code from the latest email in an inbox. Use this when an email has already arrived and you need to extract the code.",
      inputSchema: {
        type: "object" as const,
        properties: {
          email: {
            type: "string",
            description: "The inbox email address",
          },
          include_body: {
            type: "boolean",
            description: "Include raw text body as fallback if OTP not found (default: true)",
          },
        },
        required: ["email"],
      },
    },
    {
      name: "get_emails",
      description:
        "List all emails received in an inbox, sorted by date (newest first).",
      inputSchema: {
        type: "object" as const,
        properties: {
          email: {
            type: "string",
            description: "The inbox email address",
          },
        },
        required: ["email"],
      },
    },
    {
      name: "wait_for_email",
      description:
        "Wait for a new email to arrive in an inbox. Blocks until an email arrives or timeout is reached.",
      inputSchema: {
        type: "object" as const,
        properties: {
          email: {
            type: "string",
            description: "The inbox email address",
          },
          timeout: {
            type: "number",
            description: "Max seconds to wait (1-60, default: 30)",
          },
        },
        required: ["email"],
      },
    },
    {
      name: "delete_inbox",
      description: "Delete a temporary email inbox and all its emails.",
      inputSchema: {
        type: "object" as const,
        properties: {
          email: {
            type: "string",
            description: "The inbox email address to delete",
          },
        },
        required: ["email"],
      },
    },
    {
      name: "list_inboxes",
      description: "List all your active temporary email inboxes.",
      inputSchema: {
        type: "object" as const,
        properties: {},
      },
    },
    {
      name: "get_quota",
      description: "Check your API usage and remaining monthly quota.",
      inputSchema: {
        type: "object" as const,
        properties: {},
      },
    },
  ],
}));

// Handle tool calls
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: rawArgs } = request.params;
  const args = (rawArgs || {}) as Record<string, any>;

  if (!API_KEY) {
    return {
      content: [{ type: "text", text: "Error: SANDMAIL_API_KEY environment variable not set. Get your key at https://sandmail.dev" }],
    };
  }

  try {
    let result: any;

    switch (name) {
      case "create_inbox":
        result = await apiRequest("POST", "/api/create", API_KEY, BASE_URL, {
          custom_domain: args?.domain,
          custom_local: args?.custom_local,
          ttl_hours: args?.ttl_hours ?? 24,
        });
        return {
          content: [{
            type: "text",
            text: `Inbox created: ${result.email}\nExpires: ${result.expires_at || "permanent"}\n\nUse this address to sign up for services. Then call wait_for_otp to get the verification code.`,
          }],
        };

      case "wait_for_otp":
        if (!args?.email) throw new Error("email is required");
        result = await apiRequest(
          "GET",
          `/api/emails/${encodeURIComponent(args.email)}/wait-for-otp?timeout=${args?.timeout ?? 30}`,
          API_KEY, BASE_URL
        );
        if (result.found) {
          return {
            content: [{
              type: "text",
              text: `OTP found: ${result.code}\nType: ${result.type}\nConfidence: ${result.confidence}\nFrom: ${result.from}\nSubject: ${result.subject}${result.verification_links?.length ? `\nVerification links: ${result.verification_links.join(", ")}` : ""}`,
            }],
          };
        } else {
          return {
            content: [{
              type: "text",
              text: `No OTP found (timed out after ${result.waited_seconds}s).${result.body_text ? `\n\nRaw email body:\n${result.body_text}` : "\nNo email received."}`,
            }],
          };
        }

      case "get_otp":
        if (!args?.email) throw new Error("email is required");
        result = await apiRequest(
          "GET",
          `/api/emails/${encodeURIComponent(args.email)}/otp?include_body=${args?.include_body !== false ? "true" : "false"}`,
          API_KEY, BASE_URL
        );
        if (result.found) {
          return {
            content: [{
              type: "text",
              text: `OTP: ${result.code}\nType: ${result.type}\nConfidence: ${result.confidence}\nFrom: ${result.from}\nSubject: ${result.subject}${result.verification_links?.length ? `\nVerification links: ${result.verification_links.join(", ")}` : ""}`,
            }],
          };
        } else {
          return {
            content: [{
              type: "text",
              text: `No OTP found in emails.${result.body_text ? `\n\nRaw email body:\n${result.body_text}` : "\nNo emails in inbox."}`,
            }],
          };
        }

      case "get_emails":
        if (!args?.email) throw new Error("email is required");
        result = await apiRequest(
          "GET",
          `/api/emails/${encodeURIComponent(args.email)}`,
          API_KEY, BASE_URL
        );
        if (!result.emails?.length) {
          return { content: [{ type: "text", text: "No emails in inbox." }] };
        }
        const emailList = result.emails
          .map((e: any, i: number) => `[${i}] From: ${e.from}\n    Subject: ${e.subject}\n    Date: ${e.date}`)
          .join("\n\n");
        return {
          content: [{ type: "text", text: `${result.count} email(s):\n\n${emailList}` }],
        };

      case "wait_for_email":
        if (!args?.email) throw new Error("email is required");
        result = await apiRequest(
          "GET",
          `/api/emails/${encodeURIComponent(args.email)}/wait?timeout=${args?.timeout ?? 30}&extract_otp=true`,
          API_KEY, BASE_URL
        );
        if (result.arrived) {
          const em = result.new_emails[0];
          let text = `Email arrived after ${result.waited_seconds}s!\nFrom: ${em.from}\nSubject: ${em.subject}\nDate: ${em.date}`;
          if (result.otp?.found) {
            text += `\n\nOTP detected: ${result.otp.code} (${result.otp.confidence})`;
          }
          return { content: [{ type: "text", text }] };
        }
        return {
          content: [{ type: "text", text: `No email arrived (timed out after ${result.waited_seconds}s).` }],
        };

      case "delete_inbox":
        if (!args?.email) throw new Error("email is required");
        await apiRequest("DELETE", "/api/delete", API_KEY, BASE_URL, {
          email: args.email,
        });
        return {
          content: [{ type: "text", text: `Inbox ${args.email} deleted.` }],
        };

      case "list_inboxes":
        result = await apiRequest("GET", "/api/tempmails", API_KEY, BASE_URL);
        if (!result.tempmails?.length) {
          return { content: [{ type: "text", text: "No active inboxes." }] };
        }
        const inboxList = result.tempmails
          .map((ib: any) => `${ib.tempmail} [${ib.status}] — ${ib.emails_count} emails`)
          .join("\n");
        return {
          content: [{ type: "text", text: `${result.tempmails.length} inbox(es):\n${inboxList}` }],
        };

      case "get_quota":
        result = await apiRequest("GET", "/api/rate-limit", API_KEY, BASE_URL);
        return {
          content: [{
            type: "text",
            text: `API Quota:\nUsed: ${result.quota.used} / ${result.quota.limit}\nRemaining: ${result.quota.remaining}\nResets: ${result.reset_date}`,
          }],
        };

      default:
        return {
          content: [{ type: "text", text: `Unknown tool: ${name}` }],
          isError: true,
        };
    }
  } catch (error: any) {
    return {
      content: [{ type: "text", text: `Error: ${error.message}` }],
      isError: true,
    };
  }
});

// Start
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch(console.error);
