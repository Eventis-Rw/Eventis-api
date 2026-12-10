import "reflect-metadata";
import { RequestMethod, VERSION_NEUTRAL, type Type } from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
  VERSION_METADATA,
} from "@nestjs/common/constants.js";
import { RouteParamtypes } from "@nestjs/common/enums/route-paramtypes.enum.js";
import { z } from "zod";

import { AppModule } from "./app.module.js";
import {
  CONSOLE_PERMISSION_KEY,
  ROLES_KEY,
} from "./common/decorators/roles.decorator.js";
import {
  IS_OPTIONAL_AUTH_KEY,
  IS_PUBLIC_KEY,
} from "./common/guards/auth.guard.js";
import { ZodValidationPipe } from "./common/pipes/zod-validation.pipe.js";

type Operation = Record<string, unknown>;
type Paths = Record<string, Record<string, Operation>>;
type RouteArgument = { data?: string; pipes?: unknown[] };

function metadata<T>(
  key: string,
  target: object,
  property?: string,
): T | undefined {
  return (
    property === undefined
      ? Reflect.getMetadata(key, target)
      : Reflect.getMetadata(key, target, property)
  ) as T | undefined;
}

function controllers(module: Type, visited = new Set<Type>()): Type[] {
  if (visited.has(module)) return [];
  visited.add(module);
  const imports: Array<Type | { module: Type }> =
    metadata<Array<Type | { module: Type }>>(MODULE_METADATA.IMPORTS, module) ??
    [];
  return [
    ...(metadata<Type[]>(MODULE_METADATA.CONTROLLERS, module) ?? []),
    ...imports.flatMap((child) =>
      controllers("module" in child ? child.module : child, visited),
    ),
  ];
}

function inputs(controller: Type, name: string, path: string) {
  const args: Record<string, RouteArgument> =
    metadata<Record<string, RouteArgument>>(
      ROUTE_ARGS_METADATA,
      controller,
      name,
    ) ?? {};
  const parameters = new Map<string, Operation>();
  for (const [, key] of path.matchAll(/\{([^}]+)\}/g)) {
    parameters.set("path:" + key, {
      in: "path",
      name: key,
      required: true,
      schema: { type: "string" },
    });
  }
  let requestBody;
  for (const [index, argument] of Object.entries(args)) {
    const kind = Number(index.split(":")[0]);
    const pipe = argument.pipes?.find((p) => p instanceof ZodValidationPipe);
    const schema =
      pipe instanceof ZodValidationPipe
        ? z.toJSONSchema(pipe.schema, {
            target: "openapi-3.0",
            io: "input",
            unrepresentable: "any",
          })
        : undefined;
    if (kind === Number(RouteParamtypes.BODY)) {
      requestBody = {
        required: true,
        content: {
          "application/json": { schema: schema ?? { type: "object" } },
        },
      };
    }
    if (
      kind !== Number(RouteParamtypes.QUERY) &&
      kind !== Number(RouteParamtypes.PARAM)
    )
      continue;
    const location = kind === Number(RouteParamtypes.QUERY) ? "query" : "path";
    const fields = argument.data
      ? { [argument.data]: schema ?? { type: "string" } }
      : (schema?.properties ?? {});
    for (const [key, field] of Object.entries(fields)) {
      parameters.set(location + ":" + key, {
        in: location,
        name: key,
        required: location === "path" || !!schema?.required?.includes(key),
        schema: field,
      });
    }
  }
  return {
    ...(parameters.size ? { parameters: [...parameters.values()] } : {}),
    ...(requestBody ? { requestBody } : {}),
  };
}

/** Read registered handlers and their validation pipes without booting the app or opening a database connection. */
export function controllerPaths(curated: Paths): Paths {
  const paths: Paths = {};
  for (const controller of controllers(AppModule)) {
    const version = metadata<string | symbol>(VERSION_METADATA, controller);
    for (const name of Object.getOwnPropertyNames(controller.prototype)) {
      const handler = (controller.prototype as Record<string, object>)[name];
      if (!handler) continue;
      const method: RequestMethod | undefined = metadata<RequestMethod>(
        METHOD_METADATA,
        handler,
      );
      if (method === undefined) continue;
      const verb = RequestMethod[method].toLowerCase();
      const path =
        "/" +
        [
          version === VERSION_NEUTRAL ? "" : "api/v" + String(version ?? "1"),
          metadata<string>(PATH_METADATA, controller),
          metadata<string>(PATH_METADATA, handler),
        ]
          .filter((s) => s && s !== "/")
          .join("/")
          .replace(/:(\w+)/g, "{$1}");
      const meta = <T>(key: string) =>
        metadata<T>(key, handler) ?? metadata<T>(key, controller);
      const secured =
        !!meta<unknown[]>(GUARDS_METADATA)?.length &&
        !meta<boolean>(IS_PUBLIC_KEY);
      const status =
        meta<number>(HTTP_CODE_METADATA) ?? (verb === "post" ? 201 : 200);
      const roles: string[] = meta<string[]>(ROLES_KEY) ?? [];
      const permission: string | undefined = meta<string>(
        CONSOLE_PERMISSION_KEY,
      );
      const operation = curated[path]?.[verb];
      const item = (paths[path] ??= {});
      const input = inputs(controller, name, path);
      item[verb] = {
        operationId:
          verb +
          "_" +
          path.replace(/[^a-zA-Z0-9]+(.)/g, (_, letter: string) =>
            letter.toUpperCase(),
          ),
        tags: [
          controller.name
            .replace(/Controller$/, "")
            .replace(/([a-z])([A-Z])/g, "$1 $2")
            .replace("Find Love", "FindLove"),
        ],
        summary: name
          .replace(/([a-z])([A-Z])/g, "$1 $2")
          .replace(/^./, (first) => first.toUpperCase()),
        ...(roles.length || permission
          ? {
              description: [
                roles.length && "Required role: " + roles.join(" or ") + ".",
                permission && "Console permission: " + permission + ".",
              ]
                .filter(Boolean)
                .join(" "),
            }
          : {}),
        ...(secured
          ? {
              security: meta<boolean>(IS_OPTIONAL_AUTH_KEY)
                ? [{}, { bearerAuth: [] }]
                : [{ bearerAuth: [] }],
            }
          : {}),
        ...input,
        responses: {
          [status]: {
            description:
              status === 204 ? "No content." : "Successful response.",
          },
          ...(secured
            ? { "401": { description: "Authentication required." } }
            : {}),
          ...(input.parameters || input.requestBody
            ? { "422": { description: "Request validation failed." } }
            : {}),
          ...(roles.length || permission
            ? { "403": { description: "Insufficient permissions." } }
            : {}),
        },
        ...operation,
      };
    }
  }
  return paths;
}
