import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { cert, getApps, initializeApp, type App } from "firebase-admin/app";
import { getMessaging, type Messaging } from "firebase-admin/messaging";
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";

type FirebaseServiceAccount = {
  project_id: string;
  client_email: string;
  private_key: string;
};

@Injectable()
export class FirebaseAdminService implements OnModuleInit {
  private readonly logger = new Logger(FirebaseAdminService.name);
  private app?: App;
  private messaging?: Messaging;

  async onModuleInit(): Promise<void> {
    const configuredPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
    const defaultPaths = [
      resolve(process.cwd(), "config/firebase-service-account.json"),
      resolve(process.cwd(), "src/config/firebase-service-account.json"),
    ];
    const candidatePaths = configuredPath
      ? [resolve(process.cwd(), configuredPath), ...defaultPaths]
      : defaultPaths;

    try {
      let serviceAccountPath: string | undefined;
      for (const candidate of candidatePaths) {
        try {
          await access(candidate);
          serviceAccountPath = candidate;
          break;
        } catch {
          // Try the next supported local or deployed path.
        }
      }
      if (!serviceAccountPath) {
        throw new Error("Firebase service account file was not found");
      }
      const credentials = JSON.parse(
        await readFile(serviceAccountPath, "utf8"),
      ) as Partial<FirebaseServiceAccount>;
      if (
        !credentials.project_id ||
        !credentials.client_email ||
        !credentials.private_key
      ) {
        throw new Error("Firebase service account is missing required fields");
      }

      this.app =
        getApps()[0] ??
        initializeApp({
          credential: cert({
            projectId: credentials.project_id,
            clientEmail: credentials.client_email,
            privateKey: credentials.private_key.replace(/\\n/g, "\n"),
          }),
        });
      this.messaging = getMessaging(this.app);
      this.logger.log(`Firebase Admin initialized for project ${credentials.project_id}`);
    } catch (error) {
      this.logger.warn(
        `Firebase Admin is unavailable: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async send(
    token: string,
    title: string,
    body: string,
    data: Record<string, unknown>,
  ): Promise<string> {
    if (!this.messaging) {
      throw new Error("Firebase Admin is not initialized");
    }

    return this.messaging.send({
      token,
      notification: { title, body },
      data: Object.fromEntries(
        Object.entries(data).map(([key, value]) => [
          key,
          typeof value === "string" ? value : JSON.stringify(value),
        ]),
      ),
      android: {
        priority: "high",
        notification: { channelId: "eventis", sound: "default" },
      },
    });
  }
}
