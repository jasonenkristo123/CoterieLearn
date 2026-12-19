import { sql } from "drizzle-orm";
import { char, customType, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid, vector } from "drizzle-orm/pg-core";

const tsvector = customType<{ data: string }>({
    dataType() {
        return 'tsvector'
    }
});

export const userRoleEnum = pgEnum('user_role', ['USER', 'ADMIN']);
export const roomRoleEnum = pgEnum('room_role', ['LEADER', 'MEMBER']);
export const docStatusEnum = pgEnum('doc_status', ['PENDING', 'PROCESSING', 'READY', 'FAILED']);
export const quizStatusEnum = pgEnum('quiz_status', ['PENDING', 'GENERATING', 'READY', 'FAILED']);
export const senderTypeEnum = pgEnum('sender_type', ['USER', 'AI']);
export const apiProviderEnum = pgEnum('api_provider', ['gemini', 'groq', 'openai', 'anthropic', 'openrouter', 'deepseek', 'ollama']);

export const users = pgTable('users', {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull().unique(),
    name: text('name').notNull(),
    avatarUrl: text('avatar_url'),
    passwordHash: text('password_hash'),
    role: userRoleEnum('role').default('USER').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const oauthAccounts = pgTable(
    'oauth_accounts',
    {
        id: uuid('id').defaultRandom().primaryKey(),
        userId: uuid('user_id')
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        provider: text('provider').notNull(),
        providerAccountId: text('provider_account_id').notNull(),
        createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    },
    (table) => [uniqueIndex('uq_oauth_provider_account').on(table.provider, table.providerAccountId)],
);

export const refreshTokens = pgTable(
    'refresh_tokens',
    {
        id: uuid('id').defaultRandom().primaryKey(),
        userId: uuid('user_id')
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        tokenHash: text('token_hash').notNull().unique(),
        familyId: uuid('family_id').notNull(),
        expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
        revokedAt: timestamp('revoked_at', { withTimezone: true }),
        userAgent: text('user_agent'),
        createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    },
    (table) => [
        index('idx_refresh_tokens_active')
            .on(table.tokenHash)
            .where(sql`${table.revokedAt} IS NULL`),
    ],
);

export const userApiKeys = pgTable(
    'user_api_keys',
    {
        id: uuid('id').defaultRandom().primaryKey(),
        userId: uuid('user_id')
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        provider: apiProviderEnum('provider').notNull(),
        encryptedKey: text('encrypted_key').notNull(),
        iv: text('iv').notNull(),
        authTag: text('auth_tag').notNull(),
        updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    },
    (table) => [uniqueIndex('uq_user_api_key_provider').on(table.userId, table.provider)],
);

export const rooms = pgTable('rooms', {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    inviteCode: text('invite_code').notNull().unique(),
    ownerId: uuid('owner_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
    docVersion: integer('doc_version').default(1).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const roomMembers = pgTable(
    'room_members',
    {
        id: uuid('id').defaultRandom().primaryKey(),
        roomId: uuid('room_id')
            .notNull()
            .references(() => rooms.id, { onDelete: 'cascade' }),
        userId: uuid('user_id')
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        role: roomRoleEnum('role').default('MEMBER').notNull(),
        joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
    },
    (table) => [uniqueIndex('uq_room_members_room_user').on(table.roomId, table.userId)],
);

export const documents = pgTable(
    'documents',
    {
        id: uuid('id').defaultRandom().primaryKey(),
        roomId: uuid('room_id')
            .notNull()
            .references(() => rooms.id, { onDelete: 'cascade' }),
        uploadedBy: uuid('uploaded_by')
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        fileName: text('file_name').notNull(),
        storageKey: text('storage_key').notNull(),
        fileSizeBytes: integer('file_size_bytes').notNull(),
        pageCount: integer('page_count'),
        status: docStatusEnum('status').default('PENDING').notNull(),
        errorMessage: text('error_message'),
        createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    },
    (table) => [index('idx_documents_room_id').on(table.roomId)],
);

export const documentChunks = pgTable(
    'document_chunks',
    {
        id: uuid('id').defaultRandom().primaryKey(),
        documentId: uuid('document_id')
            .notNull()
            .references(() => documents.id, { onDelete: 'cascade' }),
        roomId: uuid('room_id')
            .notNull()
            .references(() => rooms.id, { onDelete: 'cascade' }),
        pageNumber: integer('page_number').notNull(),
        chunkIndex: integer('chunk_index').notNull(),
        content: text('content').notNull(),
        contentTsv: tsvector('content_tsv').generatedAlwaysAs(sql`to_tsvector('simple', content)`),
        embedding: vector('embedding', { dimensions: 768 }).notNull(),
    },
    (table) => [
        index('idx_chunks_room_id').on(table.roomId),
        index('idx_chunks_content_tsv_gin').using('gin', table.contentTsv),
        index('idx_chunks_embedding_hnsw').using('hnsw', table.embedding.op('vector_cosine_ops')),
    ],
);

export const messages = pgTable(
    'messages',
    {
        id: uuid('id').defaultRandom().primaryKey(),
        roomId: uuid('room_id')
            .notNull()
            .references(() => rooms.id, { onDelete: 'cascade' }),
        senderId: uuid('sender_id').references(() => users.id, { onDelete: 'set null' }),
        senderType: senderTypeEnum('sender_type').notNull(),
        content: text('content').notNull(),
        citations: jsonb('citations'),
        createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    },
    (table) => [index('idx_messages_room_created').on(table.roomId, table.createdAt)],
);

export const quizzes = pgTable('quizzes', {
    id: uuid('id').defaultRandom().primaryKey(),
    roomId: uuid('room_id')
        .notNull()
        .references(() => rooms.id, { onDelete: 'cascade' }),
    createdBy: uuid('created_by')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    status: quizStatusEnum('status').default('PENDING').notNull(),
    totalRequested: integer('total_requested').notNull(),
    totalGenerated: integer('total_generated').default(0).notNull(),
    sourceDocIds: jsonb('source_doc_ids').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const quizQuestions = pgTable(
    'quiz_questions',
    {
        id: uuid('id').defaultRandom().primaryKey(),
        quizId: uuid('quiz_id')
            .notNull()
            .references(() => quizzes.id, { onDelete: 'cascade' }),
        questionNumber: integer('question_number').notNull(),
        questionText: text('question_text').notNull(),
        options: jsonb('options').notNull(),
        correctOption: char('correct_option', { length: 1 }).notNull(),
        explanation: text('explanation').notNull(),
        citationFile: text('citation_file').notNull(),
        citationPage: integer('citation_page').notNull(),
    },
    (table) => [index('idx_quiz_questions_quiz_id').on(table.quizId)],
);

export const quizAttempts = pgTable(
    'quiz_attempts',
    {
        id: uuid('id').defaultRandom().primaryKey(),
        quizId: uuid('quiz_id')
            .notNull()
            .references(() => quizzes.id, { onDelete: 'cascade' }),
        userId: uuid('user_id')
            .notNull()
            .references(() => users.id, { onDelete: 'cascade' }),
        score: integer('score').notNull(),
        totalQuestions: integer('total_questions').notNull(),
        answers: jsonb('answers').notNull(),
        completedAt: timestamp('completed_at', { withTimezone: true }).defaultNow().notNull(),
    },
    (table) => [index('idx_quiz_attempts_quiz_user').on(table.quizId, table.userId)],
);