// Generated from jian-gateway OpenAPI. Run pnpm protocol:generate.
export interface paths {
    "/health": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Check gateway health */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            status: "ok";
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/agents": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List agents */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            name: string;
                            description: string;
                            role: ("personal-assistant" | "developer" | "research-partner" | "creative-partner" | "writing-partner" | "project-planner" | "learning-companion") | null;
                            instructions: string;
                            avatar: string | null;
                            archived: boolean;
                            /** Format: date-time */
                            createdAt: string;
                            /** Format: date-time */
                            updatedAt: string;
                        }[];
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        put?: never;
        /** Create an agent */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        name: string;
                        description?: string | null;
                        role?: ("personal-assistant" | "developer" | "research-partner" | "creative-partner" | "writing-partner" | "project-planner" | "learning-companion") | null;
                        instructions?: string | null;
                        avatar?: string | null;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            name: string;
                            description: string;
                            role: ("personal-assistant" | "developer" | "research-partner" | "creative-partner" | "writing-partner" | "project-planner" | "learning-companion") | null;
                            instructions: string;
                            avatar: string | null;
                            archived: boolean;
                            /** Format: date-time */
                            createdAt: string;
                            /** Format: date-time */
                            updatedAt: string;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/agents/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read an agent */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            name: string;
                            description: string;
                            role: ("personal-assistant" | "developer" | "research-partner" | "creative-partner" | "writing-partner" | "project-planner" | "learning-companion") | null;
                            instructions: string;
                            avatar: string | null;
                            archived: boolean;
                            /** Format: date-time */
                            createdAt: string;
                            /** Format: date-time */
                            updatedAt: string;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        /** Delete an agent and its data */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        options?: never;
        head?: never;
        /** Update an agent */
        patch: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        name?: string;
                        description?: string | null;
                        role?: ("personal-assistant" | "developer" | "research-partner" | "creative-partner" | "writing-partner" | "project-planner" | "learning-companion") | null;
                        instructions?: string | null;
                        avatar?: string | null;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            name: string;
                            description: string;
                            role: ("personal-assistant" | "developer" | "research-partner" | "creative-partner" | "writing-partner" | "project-planner" | "learning-companion") | null;
                            instructions: string;
                            avatar: string | null;
                            archived: boolean;
                            /** Format: date-time */
                            createdAt: string;
                            /** Format: date-time */
                            updatedAt: string;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        trace?: never;
    };
    "/v1/providers/openai/device-login": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Start ChatGPT subscription sign-in */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        accountId?: string;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            loginId: string;
                            /** Format: uri */
                            verificationUrl: string;
                            userCode: string;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/providers/openai/device-login/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read ChatGPT subscription sign-in status */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            status: "pending" | "connected" | "failed";
                            account?: {
                                /** Format: uuid */
                                id: string;
                                /** @enum {string} */
                                provider: "openai" | "anthropic" | "google" | "openrouter" | "groq" | "xai" | "openai-compatible";
                                /** @enum {string} */
                                mode: "api" | "subscription";
                                /** @enum {string} */
                                credentialKind: "api-key" | "subscription-token";
                                label: string;
                                active: boolean;
                                /** Format: date-time */
                                createdAt: string;
                                baseUrl: string | null;
                            };
                            error?: string;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/providers": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List connected provider accounts */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            /** @enum {string} */
                            provider: "openai" | "anthropic" | "google" | "openrouter" | "groq" | "xai" | "openai-compatible";
                            /** @enum {string} */
                            mode: "api" | "subscription";
                            /** @enum {string} */
                            credentialKind: "api-key" | "subscription-token";
                            label: string;
                            active: boolean;
                            /** Format: date-time */
                            createdAt: string;
                            baseUrl: string | null;
                        }[];
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        put?: never;
        /** Connect a provider account */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** @enum {string} */
                        provider: "openai" | "anthropic" | "google" | "openrouter" | "groq" | "xai" | "openai-compatible";
                        /** @enum {string} */
                        mode: "api" | "subscription";
                        credential: string;
                        label?: string;
                        baseUrl?: string;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            /** @enum {string} */
                            provider: "openai" | "anthropic" | "google" | "openrouter" | "groq" | "xai" | "openai-compatible";
                            /** @enum {string} */
                            mode: "api" | "subscription";
                            /** @enum {string} */
                            credentialKind: "api-key" | "subscription-token";
                            label: string;
                            active: boolean;
                            /** Format: date-time */
                            createdAt: string;
                            baseUrl: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/providers/{id}/reconnect": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Replace credentials for a connected account */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        credential: string;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            /** @enum {string} */
                            provider: "openai" | "anthropic" | "google" | "openrouter" | "groq" | "xai" | "openai-compatible";
                            /** @enum {string} */
                            mode: "api" | "subscription";
                            /** @enum {string} */
                            credentialKind: "api-key" | "subscription-token";
                            label: string;
                            active: boolean;
                            /** Format: date-time */
                            createdAt: string;
                            baseUrl: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/providers/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Revoke a provider account and delete its credential */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        options?: never;
        head?: never;
        /** Edit a provider account label */
        patch: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        label: string;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            /** @enum {string} */
                            provider: "openai" | "anthropic" | "google" | "openrouter" | "groq" | "xai" | "openai-compatible";
                            /** @enum {string} */
                            mode: "api" | "subscription";
                            /** @enum {string} */
                            credentialKind: "api-key" | "subscription-token";
                            label: string;
                            active: boolean;
                            /** Format: date-time */
                            createdAt: string;
                            baseUrl: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        trace?: never;
    };
    "/v1/providers/{id}/activate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Activate a provider account */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            /** @enum {string} */
                            provider: "openai" | "anthropic" | "google" | "openrouter" | "groq" | "xai" | "openai-compatible";
                            /** @enum {string} */
                            mode: "api" | "subscription";
                            /** @enum {string} */
                            credentialKind: "api-key" | "subscription-token";
                            label: string;
                            active: boolean;
                            /** Format: date-time */
                            createdAt: string;
                            baseUrl: string | null;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/llm/usage": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read model usage and estimated list price */
        get: {
            parameters: {
                query?: {
                    days?: number;
                    agentId?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            provider: string;
                            modelId: string;
                            calls: number;
                            inputTokens: number;
                            outputTokens: number;
                            cachedInputTokens: number;
                            estimatedCostUsd: number | null;
                            unpricedCalls: number;
                        }[];
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/llm/models": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List models available to the active provider account */
        get: {
            parameters: {
                query: {
                    provider: "openai" | "anthropic" | "google" | "openrouter" | "groq" | "xai" | "openai-compatible";
                    accountId?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            id: string;
                            displayName?: string;
                            contextWindow?: number;
                            maxOutputTokens?: number;
                            inputModalities?: string[];
                            outputModalities?: string[];
                            reasoningEfforts?: string[];
                            family?: string;
                            lifecycle?: string;
                            tools?: boolean;
                            price?: {
                                inputPerMillion: number;
                                outputPerMillion: number;
                            };
                        }[];
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/llm/agents/{id}/conversations": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List an agent’s saved LLM conversations */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            title: string | null;
                            /** Format: date-time */
                            createdAt: string;
                        }[];
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/llm/agents/{id}/conversations/{conversationId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read an agent’s saved LLM conversation */
        get: {
            parameters: {
                query?: {
                    before?: string;
                };
                header?: never;
                path: {
                    id: string;
                    conversationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            /** @enum {string} */
                            role: "system" | "user" | "assistant" | "tool";
                            content: unknown;
                            /** Format: date-time */
                            createdAt: string;
                        }[];
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        /** Delete an agent conversation and its saved turns */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                    conversationId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/llm/agents/{id}/conversations/stream": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Stream an agent turn and save it to a conversation */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** @enum {string} */
                        provider: "openai" | "anthropic" | "google" | "openrouter" | "groq" | "xai" | "openai-compatible";
                        /** Format: uuid */
                        accountId?: string;
                        modelId: string;
                        tools?: {
                            name: string;
                            description: string;
                            inputSchema: {
                                [key: string]: unknown;
                            };
                        }[];
                        maxOutputTokens?: number;
                        temperature?: number;
                        /** Format: uuid */
                        conversationId?: string;
                        messages: ({
                            /** @enum {string} */
                            role: "user";
                            content: string | ({
                                /** @enum {string} */
                                type: "text";
                                text: string;
                            } | {
                                /** @enum {string} */
                                type: "image";
                                data: string;
                                /** Format: starts_with */
                                mediaType: string;
                            } | {
                                /** @enum {string} */
                                type: "file";
                                data: string;
                                mediaType: string;
                                filename?: string;
                            })[];
                        } | {
                            /** @enum {string} */
                            role: "assistant";
                            content: string | ({
                                /** @enum {string} */
                                type: "text";
                                text: string;
                            } | {
                                /** @enum {string} */
                                type: "file";
                                data: string;
                                mediaType: string;
                                filename?: string;
                            } | {
                                /** @enum {string} */
                                type: "tool-call";
                                toolCallId: string;
                                toolName: string;
                                input: unknown;
                            } | {
                                /** @enum {string} */
                                type: "tool-result";
                                toolCallId: string;
                                toolName: string;
                                output: unknown;
                                isError?: boolean;
                            })[];
                        } | {
                            /** @enum {string} */
                            role: "tool";
                            content: {
                                /** @enum {string} */
                                type: "tool-result";
                                toolCallId: string;
                                toolName: string;
                                output: unknown;
                                isError?: boolean;
                            }[];
                        })[];
                        runtimeTools?: "text_length"[];
                    };
                };
            };
            responses: {
                /** @description Server-sent events. Each data frame carries a LlmStreamEvent. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "text/event-stream": string;
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/llm/agents/{id}/chat/stream": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Stream an agent response, tool calls, and usage */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** @enum {string} */
                        provider: "openai" | "anthropic" | "google" | "openrouter" | "groq" | "xai" | "openai-compatible";
                        /** Format: uuid */
                        accountId?: string;
                        modelId: string;
                        tools?: {
                            name: string;
                            description: string;
                            inputSchema: {
                                [key: string]: unknown;
                            };
                        }[];
                        maxOutputTokens?: number;
                        temperature?: number;
                        messages: ({
                            /** @enum {string} */
                            role: "user";
                            content: string | ({
                                /** @enum {string} */
                                type: "text";
                                text: string;
                            } | {
                                /** @enum {string} */
                                type: "image";
                                data: string;
                                /** Format: starts_with */
                                mediaType: string;
                            } | {
                                /** @enum {string} */
                                type: "file";
                                data: string;
                                mediaType: string;
                                filename?: string;
                            })[];
                        } | {
                            /** @enum {string} */
                            role: "assistant";
                            content: string | ({
                                /** @enum {string} */
                                type: "text";
                                text: string;
                            } | {
                                /** @enum {string} */
                                type: "file";
                                data: string;
                                mediaType: string;
                                filename?: string;
                            } | {
                                /** @enum {string} */
                                type: "tool-call";
                                toolCallId: string;
                                toolName: string;
                                input: unknown;
                            } | {
                                /** @enum {string} */
                                type: "tool-result";
                                toolCallId: string;
                                toolName: string;
                                output: unknown;
                                isError?: boolean;
                            })[];
                        } | {
                            /** @enum {string} */
                            role: "tool";
                            content: {
                                /** @enum {string} */
                                type: "tool-result";
                                toolCallId: string;
                                toolName: string;
                                output: unknown;
                                isError?: boolean;
                            }[];
                        })[];
                    };
                };
            };
            responses: {
                /** @description Server-sent events. Each data frame carries a LlmStreamEvent. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "text/event-stream": string;
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/llm/agents/{id}/chat": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Run an agent with its saved role and instructions */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** @enum {string} */
                        provider: "openai" | "anthropic" | "google" | "openrouter" | "groq" | "xai" | "openai-compatible";
                        /** Format: uuid */
                        accountId?: string;
                        modelId: string;
                        tools?: {
                            name: string;
                            description: string;
                            inputSchema: {
                                [key: string]: unknown;
                            };
                        }[];
                        maxOutputTokens?: number;
                        temperature?: number;
                        messages: ({
                            /** @enum {string} */
                            role: "user";
                            content: string | ({
                                /** @enum {string} */
                                type: "text";
                                text: string;
                            } | {
                                /** @enum {string} */
                                type: "image";
                                data: string;
                                /** Format: starts_with */
                                mediaType: string;
                            } | {
                                /** @enum {string} */
                                type: "file";
                                data: string;
                                mediaType: string;
                                filename?: string;
                            })[];
                        } | {
                            /** @enum {string} */
                            role: "assistant";
                            content: string | ({
                                /** @enum {string} */
                                type: "text";
                                text: string;
                            } | {
                                /** @enum {string} */
                                type: "file";
                                data: string;
                                mediaType: string;
                                filename?: string;
                            } | {
                                /** @enum {string} */
                                type: "tool-call";
                                toolCallId: string;
                                toolName: string;
                                input: unknown;
                            } | {
                                /** @enum {string} */
                                type: "tool-result";
                                toolCallId: string;
                                toolName: string;
                                output: unknown;
                                isError?: boolean;
                            })[];
                        } | {
                            /** @enum {string} */
                            role: "tool";
                            content: {
                                /** @enum {string} */
                                type: "tool-result";
                                toolCallId: string;
                                toolName: string;
                                output: unknown;
                                isError?: boolean;
                            }[];
                        })[];
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            provider: "openai" | "anthropic" | "google" | "openrouter" | "groq" | "xai" | "openai-compatible";
                            modelId: string;
                            text: string;
                            finishReason: string;
                            toolCalls: {
                                toolCallId: string;
                                toolName: string;
                                input: unknown;
                            }[];
                            usage: {
                                inputTokens: number | null;
                                outputTokens: number | null;
                                totalTokens: number | null;
                                cachedInputTokens: number | null;
                                costUsd: number | null;
                            };
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/llm/chat": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Send a chat request through the active provider account */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** @enum {string} */
                        provider: "openai" | "anthropic" | "google" | "openrouter" | "groq" | "xai" | "openai-compatible";
                        /** Format: uuid */
                        accountId?: string;
                        modelId: string;
                        tools?: {
                            name: string;
                            description: string;
                            inputSchema: {
                                [key: string]: unknown;
                            };
                        }[];
                        maxOutputTokens?: number;
                        temperature?: number;
                        messages: ({
                            /** @enum {string} */
                            role: "system";
                            content: string;
                        } | {
                            /** @enum {string} */
                            role: "user";
                            content: string | ({
                                /** @enum {string} */
                                type: "text";
                                text: string;
                            } | {
                                /** @enum {string} */
                                type: "image";
                                data: string;
                                /** Format: starts_with */
                                mediaType: string;
                            } | {
                                /** @enum {string} */
                                type: "file";
                                data: string;
                                mediaType: string;
                                filename?: string;
                            })[];
                        } | {
                            /** @enum {string} */
                            role: "assistant";
                            content: string | ({
                                /** @enum {string} */
                                type: "text";
                                text: string;
                            } | {
                                /** @enum {string} */
                                type: "file";
                                data: string;
                                mediaType: string;
                                filename?: string;
                            } | {
                                /** @enum {string} */
                                type: "tool-call";
                                toolCallId: string;
                                toolName: string;
                                input: unknown;
                            } | {
                                /** @enum {string} */
                                type: "tool-result";
                                toolCallId: string;
                                toolName: string;
                                output: unknown;
                                isError?: boolean;
                            })[];
                        } | {
                            /** @enum {string} */
                            role: "tool";
                            content: {
                                /** @enum {string} */
                                type: "tool-result";
                                toolCallId: string;
                                toolName: string;
                                output: unknown;
                                isError?: boolean;
                            }[];
                        })[];
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            provider: "openai" | "anthropic" | "google" | "openrouter" | "groq" | "xai" | "openai-compatible";
                            modelId: string;
                            text: string;
                            finishReason: string;
                            toolCalls: {
                                toolCallId: string;
                                toolName: string;
                                input: unknown;
                            }[];
                            usage: {
                                inputTokens: number | null;
                                outputTokens: number | null;
                                totalTokens: number | null;
                                cachedInputTokens: number | null;
                                costUsd: number | null;
                            };
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
                /** @description Default Response */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            error: string;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        LlmStreamEvent: {
            /** @constant */
            type: "conversation";
            /** Format: uuid */
            conversationId: string;
        } | {
            /** @constant */
            type: "text-delta";
            text: string;
        } | {
            /** @constant */
            type: "tool-call";
            toolCallId: string;
            toolName: string;
            input: unknown;
        } | {
            /** @constant */
            type: "tool-result";
            toolCallId: string;
            toolName: string;
            output: unknown;
            isError?: boolean;
        } | {
            /** @constant */
            type: "usage";
            usage: {
                inputTokens: number | null;
                outputTokens: number | null;
                totalTokens: number | null;
                cachedInputTokens: number | null;
                costUsd: number | null;
            };
        } | {
            /** @constant */
            type: "finish";
            reason: string;
        } | {
            /** @constant */
            type: "error";
            error: string;
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export type operations = Record<string, never>;
