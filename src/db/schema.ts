import { sql } from "drizzle-orm";
import {
  pgTable,
  primaryKey,
  uuid,
  varchar,
  text,
  integer,
  bigint,
  boolean,
  timestamp,
  smallint,
  jsonb,
  uniqueIndex,
  index,
  check,
} from "drizzle-orm/pg-core";

export type UserRole = "SUPER_ADMIN" | "OWNER" | "RECEPTIONIST" | "BARBER" | "CLIENT";
export type TenantStatus = "ACTIVE" | "SUSPENDED" | "DELETED";
export type AppointmentStatus =
  | "PENDING"
  | "CONFIRMED"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "CANCELLED"
  | "NO_SHOW";
export type DepositStatus = "NOT_REQUIRED" | "PENDING" | "PAID" | "CANCELLED" | "REFUNDED";
export type ModerationStatus = "PUBLISHED" | "HIDDEN" | "FLAGGED";
export type NotificationChannel = "EMAIL" | "WHATSAPP";

export type StaffRole = "SUPER_ADMIN" | "ADMIN" | "SUPPORT" | "BILLING" | "SALES" | "AUDITOR";
export type BillingCycle = "MONTHLY" | "SEMIANNUAL" | "ANNUAL";
export type VoucherType = "FREE_MONTHS" | "PERCENT_DISCOUNT" | "FIXED_CREDIT";
export type AnnouncementSeverity = "INFO" | "WARNING" | "CRITICAL";

export const saasPlans = pgTable("saas_plans", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: varchar("code", { length: 40 }).notNull().unique(),
  name: varchar("name", { length: 100 }).notNull(),
  priceCents: integer("price_cents").notNull().default(0),
  currency: varchar("currency", { length: 8 }).notNull().default("MXN"),
  maxBarbers: integer("max_barbers").notNull().default(5),
  maxBranches: integer("max_branches").notNull().default(1),
  maxReceptionists: integer("max_receptionists"),
  photoStorageGb: integer("photo_storage_gb"),
  signupAvailable: boolean("signup_available").notNull().default(true),
  featuresJson: jsonb("features_json").$type<string[]>().notNull().default([]),
  featureFlagsJson: jsonb("feature_flags_json")
    .$type<Record<string, boolean>>()
    .notNull()
    .default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const globalSettings = pgTable("global_settings", {
  id: varchar("id", { length: 32 }).primaryKey().default("default"),
  defaultCurrency: varchar("default_currency", { length: 8 }).notNull().default("MXN"),
  defaultLocale: varchar("default_locale", { length: 16 }).notNull().default("es-MX"),
  defaultTimezone: varchar("default_timezone", { length: 64 })
    .notNull()
    .default("America/Mexico_City"),
  maintenanceMode: boolean("maintenance_mode").notNull().default(false),
  maintenanceMessage: text("maintenance_message"),
  defaultTrialDays: integer("default_trial_days").notNull().default(7),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const tenants = pgTable("tenants", {
  id: uuid("id").defaultRandom().primaryKey(),
  slug: varchar("slug", { length: 80 }).notNull().unique(),
  name: varchar("name", { length: 140 }).notNull(),
  tagline: varchar("tagline", { length: 220 }),
  phone: varchar("phone", { length: 32 }),
  address: text("address"),
  status: varchar("status", { length: 20 }).$type<TenantStatus>().notNull().default("ACTIVE"),
  planId: uuid("plan_id").references(() => saasPlans.id),
  currency: varchar("currency", { length: 8 }).notNull().default("MXN"),
  locale: varchar("locale", { length: 16 }).notNull().default("es-MX"),
  timezone: varchar("timezone", { length: 64 }).notNull().default("America/Mexico_City"),
  publicRankingsEnabled: boolean("public_rankings_enabled").notNull().default(true),
  depositRequired: boolean("deposit_required").notNull().default(false),
  depositPercent: smallint("deposit_percent").notNull().default(20),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const branches = pgTable(
  "branches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 140 }).notNull(),
    address: text("address"),
    phone: varchar("phone", { length: 32 }),
    isPrimary: boolean("is_primary").notNull().default(true),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("branches_tenant_idx").on(t.tenantId)],
);

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
    email: varchar("email", { length: 180 }).notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    fullName: varchar("full_name", { length: 140 }).notNull(),
    phone: varchar("phone", { length: 32 }),
    role: varchar("role", { length: 24 }).$type<UserRole>().notNull(),
    staffRole: varchar("staff_role", { length: 24 }).$type<StaffRole>(),
    tenantPermissionsJson: jsonb("tenant_permissions_json").$type<string[]>(),
    isActive: boolean("is_active").notNull().default(true),
    totpEnabled: boolean("totp_enabled").notNull().default(false),
    totpSecret: text("totp_secret"),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    lastLoginIp: varchar("last_login_ip", { length: 64 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("users_tenant_role_idx").on(t.tenantId, t.role)],
);

export const barbers = pgTable(
  "barbers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    displayName: varchar("display_name", { length: 120 }).notNull(),
    avatarUrl: text("avatar_url"),
    specialty: varchar("specialty", { length: 160 }).notNull().default("Corte clásico y fade"),
    bio: text("bio"),
    commissionRate: smallint("commission_rate").notNull().default(40),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("barbers_tenant_active_idx").on(t.tenantId, t.isActive)],
);

export const services = pgTable(
  "services",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 140 }).notNull(),
    description: text("description"),
    category: varchar("category", { length: 60 }).notNull().default("Cortes"),
    durationMinutes: smallint("duration_minutes").notNull().default(45),
    priceCents: integer("price_cents").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("services_tenant_active_idx").on(t.tenantId, t.isActive)],
);

export const barberServices = pgTable(
  "barber_services",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    barberId: uuid("barber_id")
      .notNull()
      .references(() => barbers.id, { onDelete: "cascade" }),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "cascade" }),
    customPriceCents: integer("custom_price_cents"),
    customDurationMinutes: smallint("custom_duration_minutes"),
  },
  (t) => [uniqueIndex("barber_services_unique_idx").on(t.barberId, t.serviceId)],
);

export const barberSchedules = pgTable(
  "barber_schedules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    barberId: uuid("barber_id")
      .notNull()
      .references(() => barbers.id, { onDelete: "cascade" }),
    dayOfWeek: smallint("day_of_week").notNull(),
    startTime: varchar("start_time", { length: 5 }).notNull(),
    endTime: varchar("end_time", { length: 5 }).notNull(),
    isWorking: boolean("is_working").notNull().default(true),
  },
  (t) => [uniqueIndex("barber_schedules_barber_day_idx").on(t.barberId, t.dayOfWeek)],
);

export const timeBlocks = pgTable(
  "time_blocks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    barberId: uuid("barber_id")
      .notNull()
      .references(() => barbers.id, { onDelete: "cascade" }),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    reason: varchar("reason", { length: 180 }).notNull().default("Bloqueo de agenda"),
    isAllDay: boolean("is_all_day").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("time_blocks_barber_range_idx").on(t.barberId, t.startsAt, t.endsAt)],
);

export const clients = pgTable(
  "clients",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    fullName: varchar("full_name", { length: 140 }).notNull(),
    phone: varchar("phone", { length: 32 }).notNull(),
    email: varchar("email", { length: 180 }),
    notes: text("notes"),
    preferences: text("preferences"),
    visitsCount: integer("visits_count").notNull().default(0),
    isFrequent: boolean("is_frequent").notNull().default(false),
    lastVisitAt: timestamp("last_visit_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("clients_tenant_phone_idx").on(t.tenantId, t.phone),
    index("clients_tenant_email_idx").on(t.tenantId, t.email),
    index("clients_user_tenant_idx").on(t.userId, t.tenantId),
    index("clients_tenant_visits_created_idx").on(t.tenantId, t.visitsCount.desc(), t.createdAt.desc()),
  ],
);

export const appointments = pgTable(
  "appointments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    barberId: uuid("barber_id")
      .notNull()
      .references(() => barbers.id, { onDelete: "restrict" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "restrict" }),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "restrict" }),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    status: varchar("status", { length: 24 })
      .$type<AppointmentStatus>()
      .notNull()
      .default("CONFIRMED"),
    priceCents: integer("price_cents").notNull(),
    tipCents: integer("tip_cents").notNull().default(0),
    depositCents: integer("deposit_cents").notNull().default(0),
    depositStatus: varchar("deposit_status", { length: 20 })
      .$type<DepositStatus>()
      .notNull()
      .default("NOT_REQUIRED"),
    bookingContactName: varchar("booking_contact_name", { length: 140 }),
    bookingContactPhone: varchar("booking_contact_phone", { length: 32 }),
    bookingContactEmail: varchar("booking_contact_email", { length: 180 }),
    manageToken: varchar("manage_token", { length: 64 }).notNull().unique(),
    reviewToken: varchar("review_token", { length: 64 }).notNull().unique(),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("appointments_tenant_starts_idx").on(t.tenantId, t.startsAt),
    index("appointments_barber_starts_idx").on(t.barberId, t.startsAt),
    index("appointments_client_starts_idx").on(t.clientId, t.startsAt.desc()),
  ],
);

export const reviews = pgTable(
  "reviews",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    appointmentId: uuid("appointment_id")
      .notNull()
      .unique()
      .references(() => appointments.id, { onDelete: "cascade" }),
    barberId: uuid("barber_id")
      .notNull()
      .references(() => barbers.id, { onDelete: "cascade" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    rating: smallint("rating").notNull(),
    comment: text("comment"),
    moderationStatus: varchar("moderation_status", { length: 20 })
      .$type<ModerationStatus>()
      .notNull()
      .default("PUBLISHED"),
    moderatedBy: uuid("moderated_by").references(() => users.id, { onDelete: "set null" }),
    moderatedAt: timestamp("moderated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("reviews_tenant_barber_status_idx").on(t.tenantId, t.barberId, t.moderationStatus),
    index("reviews_client_idx").on(t.clientId),
  ],
);

export const notificationLogs = pgTable(
  "notification_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    appointmentId: uuid("appointment_id").references(() => appointments.id, {
      onDelete: "set null",
    }),
    channel: varchar("channel", { length: 16 }).$type<NotificationChannel>().notNull(),
    recipient: varchar("recipient", { length: 180 }).notNull(),
    template: varchar("template", { length: 80 }).notNull(),
    payloadJson: jsonb("payload_json").$type<Record<string, unknown>>().notNull().default({}),
    status: varchar("status", { length: 24 }).notNull().default("SENT_SANDBOX"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("notification_logs_tenant_idx").on(t.tenantId, t.createdAt)],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "set null" }),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    action: varchar("action", { length: 80 }).notNull(),
    entityType: varchar("entity_type", { length: 60 }).notNull(),
    entityId: varchar("entity_id", { length: 80 }),
    metadataJson: jsonb("metadata_json").$type<Record<string, unknown>>().notNull().default({}),
    ipAddress: varchar("ip_address", { length: 64 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_logs_created_idx").on(t.createdAt), index("audit_logs_tenant_cursor_idx").on(t.tenantId, t.createdAt.desc(), t.id.desc()), index("audit_logs_account_security_idx").on(t.actorUserId, t.createdAt.desc(), t.id.desc()).where(sql`${t.entityType} = 'user'`)],
);

// ============================================================================
// Phase 2: POS / Caja, Commissions & Payroll, Inventory
// ============================================================================

export type PaymentMethod = "CASH" | "CARD" | "PAYMENT_LINK";
export type PaymentStatus = "PAID" | "PENDING_LINK" | "REFUNDED" | "CANCELLED";
export type InventoryMovementType = "SALE" | "RESTOCK" | "ADJUSTMENT";
export type PayrollStatus = "PENDING" | "PAID";

export const inventoryProducts = pgTable(
  "inventory_products",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    sku: varchar("sku", { length: 48 }),
    name: varchar("name", { length: 140 }).notNull(),
    category: varchar("category", { length: 60 }).notNull().default("Grooming"),
    priceCents: integer("price_cents").notNull(),
    costCents: integer("cost_cents").notNull().default(0),
    stockQuantity: integer("stock_quantity").notNull().default(0),
    lowStockThreshold: integer("low_stock_threshold").notNull().default(5),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("inventory_products_tenant_idx").on(t.tenantId, t.isActive)],
);

export const posSales = pgTable(
  "pos_sales",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    appointmentId: uuid("appointment_id").references(() => appointments.id, {
      onDelete: "set null",
    }),
    barberId: uuid("barber_id").references(() => barbers.id, { onDelete: "set null" }),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    paymentMethod: varchar("payment_method", { length: 24 }).$type<PaymentMethod>().notNull(),
    paymentStatus: varchar("payment_status", { length: 24 })
      .$type<PaymentStatus>()
      .notNull()
      .default("PAID"),
    paymentLinkUrl: text("payment_link_url"),
    loyaltyDiscountCents: integer("loyalty_discount_cents").notNull().default(0),
    depositAppliedCents: integer("deposit_applied_cents").notNull().default(0),
    serviceSubtotalCents: integer("service_subtotal_cents").notNull().default(0),
    productsSubtotalCents: integer("products_subtotal_cents").notNull().default(0),
    tipCents: integer("tip_cents").notNull().default(0),
    totalCents: integer("total_cents").notNull(),
    cashReceivedCents: integer("cash_received_cents"),
    cashChangeCents: integer("cash_change_cents"),
    checkoutRequestId: uuid("checkout_request_id"),
    checkoutRequestHash: varchar("checkout_request_hash", { length: 64 }),
    commissionRateSnapshot: smallint("commission_rate_snapshot").notNull().default(0),
    commissionCents: integer("commission_cents").notNull().default(0),
    notes: text("notes"),
    cashierUserId: uuid("cashier_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("pos_sales_checkout_request_idx").on(t.tenantId, t.checkoutRequestId),
    index("pos_sales_tenant_created_idx").on(t.tenantId, t.createdAt),
    index("pos_sales_barber_created_idx").on(t.barberId, t.createdAt),
  ],
);

export const posSaleItems = pgTable(
  "pos_sale_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    saleId: uuid("sale_id")
      .notNull()
      .references(() => posSales.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => inventoryProducts.id, { onDelete: "restrict" }),
    productNameSnapshot: varchar("product_name_snapshot", { length: 140 }).notNull(),
    quantity: integer("quantity").notNull(),
    unitPriceCents: integer("unit_price_cents").notNull(),
    lineTotalCents: integer("line_total_cents").notNull(),
  },
  (t) => [index("pos_sale_items_sale_idx").on(t.saleId)],
);

export const inventoryMovements = pgTable(
  "inventory_movements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => inventoryProducts.id, { onDelete: "cascade" }),
    saleId: uuid("sale_id").references(() => posSales.id, { onDelete: "set null" }),
    type: varchar("type", { length: 24 }).$type<InventoryMovementType>().notNull(),
    quantityDelta: integer("quantity_delta").notNull(),
    stockAfter: integer("stock_after").notNull(),
    reason: varchar("reason", { length: 180 }),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("inventory_movements_product_idx").on(t.productId, t.createdAt)],
);

export const cashRegisterCloses = pgTable(
  "cash_register_closes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    closedByUserId: uuid("closed_by_user_id").references(() => users.id, { onDelete: "set null" }),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }).notNull().defaultNow(),
    salesCount: integer("sales_count").notNull().default(0),
    cashAdjustmentCents: integer("cash_adjustment_cents").notNull().default(0),
    onlineRefundCents: integer("online_refund_cents").notNull().default(0),
    depositCollectedCents: integer("deposit_collected_cents").notNull().default(0),
    cashTotalCents: integer("cash_total_cents").notNull().default(0),
    cardTotalCents: integer("card_total_cents").notNull().default(0),
    paymentLinkTotalCents: integer("payment_link_total_cents").notNull().default(0),
    tipsTotalCents: integer("tips_total_cents").notNull().default(0),
    grandTotalCents: integer("grand_total_cents").notNull().default(0),
    countedCashCents: integer("counted_cash_cents").notNull().default(0),
    discrepancyCents: integer("discrepancy_cents").notNull().default(0),
    notes: text("notes"),
  },
  (t) => [index("cash_register_closes_tenant_idx").on(t.tenantId, t.closedAt)],
);

export const payrollPayouts = pgTable(
  "payroll_payouts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    barberId: uuid("barber_id")
      .notNull()
      .references(() => barbers.id, { onDelete: "cascade" }),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    servicesCount: integer("services_count").notNull().default(0),
    grossRevenueCents: integer("gross_revenue_cents").notNull().default(0),
    commissionCents: integer("commission_cents").notNull().default(0),
    tipsCents: integer("tips_cents").notNull().default(0),
    totalPayoutCents: integer("total_payout_cents").notNull().default(0),
    status: varchar("status", { length: 16 }).$type<PayrollStatus>().notNull().default("PAID"),
    paidAt: timestamp("paid_at", { withTimezone: true }).notNull().defaultNow(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("payroll_payouts_tenant_barber_idx").on(t.tenantId, t.barberId, t.periodEnd)],
);

// ============================================================================
// Phase 3: Marketing, Loyalty & Off-Peak Promotions
// ============================================================================

export type LoyaltyTxType = "EARN" | "REDEEM" | "BONUS" | "REVERSAL" | "EXPIRE";
export type CampaignType = "REACTIVATION" | "OFF_PEAK" | "LOYALTY_BLAST";
export type CampaignChannel = "EMAIL" | "WHATSAPP" | "BOTH";

export const loyaltyRewards = pgTable(
  "loyalty_rewards",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 140 }).notNull(),
    description: text("description"),
    pointsRequired: integer("points_required").notNull(),
    minTier: smallint("min_tier").notNull().default(0),
    discountPercent: smallint("discount_percent").notNull().default(100),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("loyalty_rewards_tenant_idx").on(t.tenantId, t.isActive)],
);

export const loyaltyTransactions = pgTable(
  "loyalty_transactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    rewardId: uuid("reward_id").references(() => loyaltyRewards.id, { onDelete: "set null" }),
    type: varchar("type", { length: 16 }).$type<LoyaltyTxType>().notNull(),
    expiryCreditId: uuid("expiry_credit_id"),
    refundEntryId: uuid("refund_entry_id"),
    sourceSaleId: uuid("source_sale_id"),
    requestId: uuid("request_id"),
    pointsDelta: integer("points_delta").notNull(),
    reason: varchar("reason", { length: 180 }).notNull(),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("loyalty_tx_tenant_client_idx").on(t.tenantId, t.clientId, t.createdAt)],
);

export const loyaltyPrograms = pgTable("loyalty_programs", {
  tenantId: uuid("tenant_id")
    .primaryKey()
    .references(() => tenants.id, { onDelete: "cascade" }),
  isActive: boolean("is_active").notNull().default(false),
  mode: varchar("mode", { length: 12 }).$type<"VISIT" | "SPEND">().notNull().default("VISIT"),
  points: integer("points").notNull().default(1),
  spendStepCents: integer("spend_step_cents").notNull().default(10000),
  silverPoints: integer("silver_points").notNull().default(100),
  goldPoints: integer("gold_points").notNull().default(300),
  vipPoints: integer("vip_points").notNull().default(600),
  expiryDays: integer("expiry_days").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
export const loyaltyEnrollments = pgTable(
  "loyalty_enrollments",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    clientId: uuid("client_id").notNull(),
    enrolledAt: timestamp("enrolled_at", { withTimezone: true }).notNull().defaultNow(),
    campaignOptIn: boolean("campaign_opt_in").notNull().default(false),
    birthMonth: smallint("birth_month"),
    birthDay: smallint("birth_day"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.clientId] })],
);

export const loyaltyPosTokens = pgTable("loyalty_pos_tokens", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  clientId: uuid("client_id").notNull(),
  rewardId: uuid("reward_id").notNull(),
  userId: uuid("user_id").notNull(),
  tokenHash: varchar("token_hash",{length:64}).notNull().unique(),
  pointsRequired: integer("points_required").notNull(),
  discountPercent: smallint("discount_percent").notNull(),
  issuedAt: timestamp("issued_at",{withTimezone:true}).notNull().defaultNow(),
  expiresAt: timestamp("expires_at",{withTimezone:true}).notNull(),
  usedSaleId: uuid("used_sale_id"),
});
export const loyaltyPointLots = pgTable("loyalty_point_lots", {
  creditId: uuid("credit_id").primaryKey().references(()=>loyaltyTransactions.id,{onDelete:"cascade"}),
  tenantId: uuid("tenant_id").notNull(), clientId: uuid("client_id").notNull(),
  expiresAt: timestamp("expires_at",{withTimezone:true}).notNull(), remaining: integer("remaining").notNull(),
  expired: integer("expired").notNull().default(0),
});

export const offPeakPromotions = pgTable(
  "off_peak_promotions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 140 }).notNull(),
    code: varchar("code", { length: 40 }).notNull(),
    discountPercent: smallint("discount_percent").notNull(),
    daysOfWeekJson: jsonb("days_of_week_json").$type<number[]>().notNull().default([1, 2, 3]),
    startTime: varchar("start_time", { length: 5 }).notNull().default("10:00"),
    endTime: varchar("end_time", { length: 5 }).notNull().default("14:00"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("off_peak_promotions_tenant_idx").on(t.tenantId, t.isActive)],
);

export const marketingCampaigns = pgTable(
  "marketing_campaigns",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 160 }).notNull(),
    type: varchar("type", { length: 24 }).$type<CampaignType>().notNull(),
    channel: varchar("channel", { length: 16 }).$type<CampaignChannel>().notNull().default("BOTH"),
    messageBody: text("message_body").notNull(),
    recipientsCount: integer("recipients_count").notNull().default(0),
    status: varchar("status", { length: 24 }).notNull().default("SENT"),
    sentByUserId: uuid("sent_by_user_id").references(() => users.id, { onDelete: "set null" }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("marketing_campaigns_tenant_idx").on(t.tenantId, t.sentAt)],
);

// ============================================================================
// Phase 4: SaaS Subscriptions & Billing
// ============================================================================

export type SubscriptionStatus = "TRIALING" | "ACTIVE" | "PAST_DUE" | "CANCELLED";
export type InvoiceStatus = "OPEN" | "PAID" | "VOID";

export const saasSubscriptions = pgTable(
  "saas_subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .unique()
      .references(() => tenants.id, { onDelete: "cascade" }),
    planId: uuid("plan_id")
      .notNull()
      .references(() => saasPlans.id),
    status: varchar("status", { length: 20 })
      .$type<SubscriptionStatus>()
      .notNull()
      .default("ACTIVE"),
    billingCycle: varchar("billing_cycle", { length: 20 })
      .$type<BillingCycle>()
      .notNull()
      .default("MONTHLY"),
    trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
    effectivePriceCents: integer("effective_price_cents").notNull().default(0),
    appliedVoucherId: uuid("applied_voucher_id"),
    currentPeriodStart: timestamp("current_period_start", { withTimezone: true })
      .notNull()
      .defaultNow(),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("saas_subscriptions_status_idx").on(t.status)],
);

export const saasInvoices = pgTable(
  "saas_invoices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    subscriptionId: uuid("subscription_id").references(() => saasSubscriptions.id, {
      onDelete: "set null",
    }),
    invoiceNumber: varchar("invoice_number", { length: 48 }).notNull().unique(),
    amountCents: integer("amount_cents").notNull(),
    currency: varchar("currency", { length: 8 }).notNull().default("MXN"),
    status: varchar("status", { length: 16 }).$type<InvoiceStatus>().notNull().default("OPEN"),
    periodLabel: varchar("period_label", { length: 64 }).notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
  },
  (t) => [index("saas_invoices_tenant_issued_idx").on(t.tenantId, t.issuedAt)],
);

// ============================================================================
// Module 13: Client VIP Memberships (Monthly Plans, Credits & Auto-Renewal)
// ============================================================================

export type ClientMembershipStatus = "ACTIVE" | "PAUSED" | "CANCELLED" | "EXPIRED";
export type MembershipUsageAction = "CONSUME" | "RENEW" | "ADJUST";

export const membershipPlans = pgTable(
  "membership_plans",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 140 }).notNull(),
    description: text("description"),
    priceCents: integer("price_cents").notNull(),
    currency: varchar("currency", { length: 8 }).notNull().default("MXN"),
    billingCycleDays: smallint("billing_cycle_days").notNull().default(30),
    includedCredits: integer("included_credits"),
    isUnlimited: boolean("is_unlimited").notNull().default(false),
    benefitsJson: jsonb("benefits_json").$type<string[]>().notNull().default([]),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("membership_plans_tenant_idx").on(t.tenantId, t.isActive)],
);

export const clientMemberships = pgTable(
  "client_memberships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    planId: uuid("plan_id")
      .notNull()
      .references(() => membershipPlans.id, { onDelete: "restrict" }),
    status: varchar("status", { length: 20 })
      .$type<ClientMembershipStatus>()
      .notNull()
      .default("ACTIVE"),
    creditsRemaining: integer("credits_remaining"),
    autoRenew: boolean("auto_renew").notNull().default(true),
    currentPeriodStart: timestamp("current_period_start", { withTimezone: true })
      .notNull()
      .defaultNow(),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }).notNull(),
    renewalsCount: integer("renewals_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("client_memberships_tenant_status_idx").on(t.tenantId, t.status),
    index("client_memberships_client_idx").on(t.clientId),
  ],
);

export const membershipUsageLogs = pgTable(
  "membership_usage_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    membershipId: uuid("membership_id")
      .notNull()
      .references(() => clientMemberships.id, { onDelete: "cascade" }),
    appointmentId: uuid("appointment_id").references(() => appointments.id, {
      onDelete: "set null",
    }),
    action: varchar("action", { length: 16 }).$type<MembershipUsageAction>().notNull(),
    creditsDelta: integer("credits_delta").notNull().default(0),
    creditsAfter: integer("credits_after"),
    notes: varchar("notes", { length: 200 }),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("membership_usage_logs_membership_idx").on(t.membershipId, t.createdAt)],
);

// ============================================================================
// Module 14: Virtual Walk-In Queue (No-Appointment Reception & Auto-Assign)
// ============================================================================

export type WalkInStatus =
  | "WAITING"
  | "CALLED"
  | "IN_CHAIR"
  | "COMPLETED"
  | "NO_SHOW"
  | "CANCELLED";

export const walkinQueueEntries = pgTable(
  "walkin_queue_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    branchId: uuid("branch_id").references(() => branches.id, { onDelete: "set null" }),
    ticketCode: varchar("ticket_code", { length: 16 }).notNull(),
    clientName: varchar("client_name", { length: 140 }).notNull(),
    clientPhone: varchar("client_phone", { length: 32 }).notNull(),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "restrict" }),
    preferredBarberId: uuid("preferred_barber_id").references(() => barbers.id, {
      onDelete: "set null",
    }),
    assignedBarberId: uuid("assigned_barber_id").references(() => barbers.id, {
      onDelete: "set null",
    }),
    status: varchar("status", { length: 20 }).$type<WalkInStatus>().notNull().default("WAITING"),
    estimatedWaitMinutes: integer("estimated_wait_minutes").notNull().default(0),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
    calledAt: timestamp("called_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    notes: text("notes"),
  },
  (t) => [
    index("walkin_queue_tenant_status_idx").on(t.tenantId, t.status, t.joinedAt),
  ],
);

// ============================================================================
// Module 15: Smart Waitlist (Auto-Notify on Cancellation)
// ============================================================================

export type WaitlistStatus = "WAITING" | "NOTIFIED" | "BOOKED" | "CANCELLED";
export type WaitlistTimeWindow = "ANY" | "MORNING" | "AFTERNOON" | "EVENING";

export const waitlistEntries = pgTable(
  "waitlist_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "restrict" }),
    barberId: uuid("barber_id").references(() => barbers.id, { onDelete: "set null" }),
    desiredDate: varchar("desired_date", { length: 10 }).notNull(),
    preferredTimeWindow: varchar("preferred_time_window", { length: 16 })
      .$type<WaitlistTimeWindow>()
      .notNull()
      .default("ANY"),
    clientName: varchar("client_name", { length: 140 }).notNull(),
    clientPhone: varchar("client_phone", { length: 32 }).notNull(),
    clientEmail: varchar("client_email", { length: 180 }),
    status: varchar("status", { length: 20 }).$type<WaitlistStatus>().notNull().default("WAITING"),
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("waitlist_tenant_date_status_idx").on(t.tenantId, t.desiredDate, t.status),
  ],
);

// ============================================================================
// Module 16: Gift Cards & Prepaid Packages
// ============================================================================

export type GiftCardType = "GIFT_CARD" | "PREPAID_PACKAGE";
export type GiftCardStatus = "ACTIVE" | "DEPLETED" | "EXPIRED" | "CANCELLED";
export type RedemptionChannel = "POS" | "BOOKING" | "MANUAL";

export const prepaidPackagePlans = pgTable(
  "prepaid_package_plans",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 140 }).notNull(),
    description: text("description"),
    serviceId: uuid("service_id").references(() => services.id, { onDelete: "set null" }),
    totalCredits: integer("total_credits").notNull(),
    priceCents: integer("price_cents").notNull(),
    validityDays: integer("validity_days").notNull().default(180),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("prepaid_package_plans_tenant_idx").on(t.tenantId, t.isActive)],
);

export const giftCards = pgTable(
  "gift_cards",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    code: varchar("code", { length: 32 }).notNull(),
    type: varchar("type", { length: 24 }).$type<GiftCardType>().notNull(),
    packagePlanId: uuid("package_plan_id").references(() => prepaidPackagePlans.id, {
      onDelete: "set null",
    }),
    serviceId: uuid("service_id").references(() => services.id, { onDelete: "set null" }),
    title: varchar("title", { length: 140 }).notNull(),
    initialBalanceCents: integer("initial_balance_cents").notNull().default(0),
    remainingBalanceCents: integer("remaining_balance_cents").notNull().default(0),
    totalCredits: integer("total_credits").notNull().default(0),
    remainingCredits: integer("remaining_credits").notNull().default(0),
    purchaserName: varchar("purchaser_name", { length: 140 }),
    recipientName: varchar("recipient_name", { length: 140 }).notNull(),
    recipientEmail: varchar("recipient_email", { length: 180 }),
    recipientPhone: varchar("recipient_phone", { length: 32 }),
    status: varchar("status", { length: 20 }).$type<GiftCardStatus>().notNull().default("ACTIVE"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("gift_cards_tenant_code_uq").on(t.tenantId, t.code),
    index("gift_cards_tenant_status_idx").on(t.tenantId, t.status, t.createdAt),
  ],
);

export const giftCardRedemptions = pgTable(
  "gift_card_redemptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    giftCardId: uuid("gift_card_id")
      .notNull()
      .references(() => giftCards.id, { onDelete: "cascade" }),
    appointmentId: uuid("appointment_id").references(() => appointments.id, {
      onDelete: "set null",
    }),
    posSaleId: uuid("pos_sale_id").references(() => posSales.id, { onDelete: "set null" }),
    channel: varchar("channel", { length: 16 }).$type<RedemptionChannel>().notNull(),
    amountCents: integer("amount_cents").notNull().default(0),
    creditsUsed: integer("credits_used").notNull().default(0),
    notes: text("notes"),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    reversedByUserId: uuid("reversed_by_user_id").references(() => users.id, { onDelete:"set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("gift_card_redemptions_card_idx").on(t.giftCardId, t.createdAt)],
);

// ============================================================================
// Module 17: Barber Portfolio / Haircut Gallery
// ============================================================================

export const barberPortfolioItems = pgTable(
  "barber_portfolio_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    barberId: uuid("barber_id")
      .notNull()
      .references(() => barbers.id, { onDelete: "cascade" }),
    serviceId: uuid("service_id").references(() => services.id, { onDelete: "set null" }),
    title: varchar("title", { length: 140 }).notNull(),
    caption: text("caption"),
    imageUrl: text("image_url").notNull(),
    styleTag: varchar("style_tag", { length: 60 }),
    isFeatured: boolean("is_featured").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("barber_portfolio_tenant_barber_idx").on(t.tenantId, t.barberId, t.createdAt),
  ],
);

// ============================================================================
// Module 18: PWA Web Push Subscriptions
// ============================================================================

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    clientPhone: varchar("client_phone", { length: 32 }),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: varchar("user_agent", { length: 240 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("push_subscriptions_endpoint_uq").on(t.endpoint),
    index("push_subscriptions_tenant_user_idx").on(t.tenantId, t.userId),
  ],
);

// ============================================================================
// Module 19: CFDI 4.0 (Mexico) & Thermal / PDF Receipts
// ============================================================================

export type ReceiptType = "TICKET" | "CFDI_4_0";
export type ReceiptPacStatus =
  | "TICKET_ONLY"
  | "TIMBRADO_SANDBOX"
  | "TIMBRADO_LIVE"
  | "CANCELLED";

export const tenantFiscalProfiles = pgTable("tenant_fiscal_profiles", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .unique()
    .references(() => tenants.id, { onDelete: "cascade" }),
  rfc: varchar("rfc", { length: 13 }).notNull(),
  razonSocial: varchar("razon_social", { length: 180 }).notNull(),
  regimenFiscal: varchar("regimen_fiscal", { length: 8 }).notNull().default("626"),
  postalCode: varchar("postal_code", { length: 10 }).notNull(),
  serie: varchar("serie", { length: 12 }).notNull().default("VRN"),
  nextFolio: integer("next_folio").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const saleReceipts = pgTable(
  "sale_receipts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    posSaleId: uuid("pos_sale_id")
      .notNull()
      .references(() => posSales.id, { onDelete: "cascade" }),
    receiptType: varchar("receipt_type", { length: 16 }).$type<ReceiptType>().notNull(),
    folio: varchar("folio", { length: 32 }).notNull(),
    cfdiUuid: varchar("cfdi_uuid", { length: 64 }),
    pacStatus: varchar("pac_status", { length: 24 })
      .$type<ReceiptPacStatus>()
      .notNull()
      .default("TICKET_ONLY"),
    receptorRfc: varchar("receptor_rfc", { length: 13 }).notNull().default("XAXX010101000"),
    receptorName: varchar("receptor_name", { length: 180 }).notNull().default("PUBLICO EN GENERAL"),
    receptorRegimen: varchar("receptor_regimen", { length: 8 }).notNull().default("616"),
    receptorUsoCfdi: varchar("receptor_uso_cfdi", { length: 8 }).notNull().default("S01"),
    receptorPostalCode: varchar("receptor_postal_code", { length: 10 }),
    receptorEmail: varchar("receptor_email", { length: 180 }),
    receptorPhone: varchar("receptor_phone", { length: 32 }),
    subtotalCents: integer("subtotal_cents").notNull().default(0),
    ivaCents: integer("iva_cents").notNull().default(0),
    tipCents: integer("tip_cents").notNull().default(0),
    totalCents: integer("total_cents").notNull().default(0),
    currency: varchar("currency", { length: 8 }).notNull().default("MXN"),
    xmlContent: text("xml_content"),
    shareToken: varchar("share_token", { length: 64 }).notNull().unique(),
    sentViaEmail: boolean("sent_via_email").notNull().default(false),
    sentViaWhatsapp: boolean("sent_via_whatsapp").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("sale_receipts_tenant_created_idx").on(t.tenantId, t.createdAt),
    index("sale_receipts_sale_idx").on(t.posSaleId),
  ],
);

// ============================================================================
// P0 Security Hardening: Webhook Idempotency, Revocable Sessions, Rate Limits
// ============================================================================

export const paymentWebhookEvents = pgTable(
  "payment_webhook_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    provider: varchar("provider", { length: 32 }).notNull(),
    eventId: varchar("event_id", { length: 180 }).notNull(),
    providerAccountId: uuid("provider_account_id"),
    eventType: varchar("event_type", { length: 120 }).notNull(),
    referenceType: varchar("reference_type", { length: 64 }),
    referenceId: varchar("reference_id", { length: 120 }),
    amountCents: integer("amount_cents"),
    currency: varchar("currency", { length: 12 }),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("payment_webhook_provider_event_uq").on(t.provider, t.eventId)],
);

export const revokedSessions = pgTable(
  "revoked_sessions",
  {
    jti: varchar("jti", { length: 96 }).primaryKey(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("revoked_sessions_expires_idx").on(t.expiresAt)],
);

export const authLoginAttempts = pgTable(
  "auth_login_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    identifier: varchar("identifier", { length: 240 }).notNull().unique(),
    failedCount: integer("failed_count").notNull().default(0),
    windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull().defaultNow(),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("auth_login_attempts_locked_idx").on(t.lockedUntil)],
);

// ============================================================================
// Staff OS v2.0 Phase 1: Recovery Codes, Sessions, SaaS Vouchers & Announcements
// ============================================================================

export const userRecoveryCodes = pgTable(
  "user_recovery_codes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("user_recovery_codes_user_idx").on(t.userId)],
);

export const userSessions = pgTable(
  "user_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    jti: varchar("jti", { length: 96 }).notNull().unique(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionKind: varchar("session_kind", { length: 16 }).$type<"PRIMARY" | "SUPPORT" | "LEGACY">().notNull().default("PRIMARY"),
    parentJti: varchar("parent_jti", { length: 96 }),
    proofHash: varchar("proof_hash", { length: 64 }),
    deviceHash: varchar("device_hash", { length: 64 }),
    deviceRecognized: boolean("device_recognized").notNull().default(false),
    proofMismatchAt: timestamp("proof_mismatch_at", { withTimezone: true }),
    ipAddress: varchar("ip_address", { length: 64 }),
    userAgent: text("user_agent"),
    isTrusted: boolean("is_trusted").notNull().default(false),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("user_sessions_user_idx").on(t.userId, t.revokedAt),
    index("user_sessions_device_idx").on(t.userId, t.deviceHash).where(sql`${t.deviceHash} IS NOT NULL`),
    uniqueIndex("user_sessions_one_primary_idx").on(t.userId).where(sql`${t.revokedAt} IS NULL AND ${t.sessionKind} = 'PRIMARY'`),
    uniqueIndex("user_sessions_one_support_idx").on(t.parentJti).where(sql`${t.revokedAt} IS NULL AND ${t.sessionKind} = 'SUPPORT'`),
    check("user_sessions_kind_parent_check", sql`(${t.sessionKind} = 'PRIMARY' AND ${t.parentJti} IS NULL) OR (${t.sessionKind} = 'SUPPORT' AND ${t.parentJti} IS NOT NULL AND ${t.parentJti} <> ${t.jti}) OR (${t.sessionKind} = 'LEGACY' AND ${t.revokedAt} IS NOT NULL AND ${t.parentJti} IS NULL)`),
  ],
);

export const saasVouchers = pgTable(
  "saas_vouchers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    code: varchar("code", { length: 64 }).notNull().unique(),
    campaignName: varchar("campaign_name", { length: 120 }),
    type: varchar("type", { length: 24 }).$type<VoucherType>().notNull().default("FREE_MONTHS"),
    freeMonths: integer("free_months").notNull().default(1),
    discountPercent: smallint("discount_percent").notNull().default(0),
    fixedCreditCents: integer("fixed_credit_cents").notNull().default(0),
    planCode: varchar("plan_code", { length: 40 }),
    targetTenantId: uuid("target_tenant_id").references(() => tenants.id, { onDelete: "set null" }),
    maxRedemptions: integer("max_redemptions").notNull().default(1),
    maxPerTenant: integer("max_per_tenant").notNull().default(1),
    redemptionsCount: integer("redemptions_count").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    isActive: boolean("is_active").notNull().default(true),
    recipientLabel: varchar("recipient_label", { length: 160 }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("saas_vouchers_active_idx").on(t.isActive, t.createdAt)],
);

export const saasVoucherRedemptions = pgTable(
  "saas_voucher_redemptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    voucherId: uuid("voucher_id")
      .notNull()
      .references(() => saasVouchers.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("saas_voucher_redemptions_voucher_tenant_idx").on(t.voucherId, t.tenantId)],
);

export const saasAnnouncements = pgTable(
  "saas_announcements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    title: varchar("title", { length: 160 }).notNull(),
    body: text("body").notNull(),
    severity: varchar("severity", { length: 16 })
      .$type<AnnouncementSeverity>()
      .notNull()
      .default("INFO"),
    isActive: boolean("is_active").notNull().default(true),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("saas_announcements_active_idx").on(t.isActive, t.createdAt)],
);

// ============================================================================
// Staff OS v2.0 Phase 2: Support Tickets, KB, Notification Templates & Affiliates
// ============================================================================

export type TicketCategory = "BILLING" | "TECHNICAL" | "ACCOUNT" | "FEATURE" | "OTHER";
export type TicketPriority = "LOW" | "MEDIUM" | "HIGH" | "URGENT";
export type TicketStatus = "OPEN" | "IN_PROGRESS" | "RESOLVED" | "CLOSED";
export type ReferralCommissionStatus = "PENDING" | "APPROVED" | "PAID";

export const saasSupportTickets = pgTable(
  "saas_support_tickets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    assignedStaffUserId: uuid("assigned_staff_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    category: varchar("category", { length: 32 })
      .$type<TicketCategory>()
      .notNull()
      .default("TECHNICAL"),
    priority: varchar("priority", { length: 16 })
      .$type<TicketPriority>()
      .notNull()
      .default("MEDIUM"),
    status: varchar("status", { length: 20 })
      .$type<TicketStatus>()
      .notNull()
      .default("OPEN"),
    subject: varchar("subject", { length: 180 }).notNull(),
    affectedModule: varchar("affected_module", { length: 80 }),
    pageUrl: text("page_url"),
    browserInfo: text("browser_info"),
    errorCode: varchar("error_code", { length: 120 }),
    stepsToReproduce: text("steps_to_reproduce"),
    expectedBehavior: text("expected_behavior"),
    actualBehavior: text("actual_behavior"),
    diagnosticsJson: jsonb("diagnostics_json").$type<Record<string, unknown>>().notNull().default({}),
    firstResponseAt: timestamp("first_response_at", { withTimezone: true }),
    firstResponseDueAt: timestamp("first_response_due_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
    slaEscalatedAt: timestamp("sla_escalated_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    satisfactionRating: smallint("satisfaction_rating"),
    satisfactionComment: text("satisfaction_comment"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("saas_support_tickets_tenant_status_idx").on(t.tenantId, t.status, t.createdAt)],
);

export const saasTicketMessages = pgTable(
  "saas_ticket_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => saasSupportTickets.id, { onDelete: "cascade" }),
    senderUserId: uuid("sender_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    senderRole: varchar("sender_role", { length: 16 }).notNull().default("OWNER"),
    body: text("body").notNull(),
    attachmentUrl: text("attachment_url"),
    isInternalNote: boolean("is_internal_note").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("saas_ticket_messages_ticket_idx").on(t.ticketId, t.createdAt)],
);

export const saasKbArticles = pgTable("saas_kb_articles", {
  id: uuid("id").defaultRandom().primaryKey(),
  slug: varchar("slug", { length: 120 }).notNull().unique(),
  category: varchar("category", { length: 64 }).notNull().default("Primeros pasos"),
  title: varchar("title", { length: 180 }).notNull(),
  content: text("content").notNull(),
  isPublished: boolean("is_published").notNull().default(true),
  createdByUserId: uuid("created_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const saasNotificationTemplates = pgTable("saas_notification_templates", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: varchar("code", { length: 64 }).notNull().unique(),
  name: varchar("name", { length: 120 }).notNull(),
  channel: varchar("channel", { length: 16 }).notNull().default("EMAIL"),
  subject: varchar("subject", { length: 180 }).notNull(),
  bodyTemplate: text("body_template").notNull(),
  variablesJson: jsonb("variables_json").$type<string[]>().notNull().default([]),
  isActive: boolean("is_active").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const saasAffiliates = pgTable("saas_affiliates", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 140 }).notNull(),
  email: varchar("email", { length: 180 }).notNull().unique(),
  referralCode: varchar("referral_code", { length: 48 }).notNull().unique(),
  commissionPercent: smallint("commission_percent").notNull().default(20),
  isActive: boolean("is_active").notNull().default(true),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const saasAffiliateReferrals = pgTable(
  "saas_affiliate_referrals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    affiliateId: uuid("affiliate_id")
      .notNull()
      .references(() => saasAffiliates.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    subscriptionAmountCents: integer("subscription_amount_cents").notNull().default(0),
    commissionCents: integer("commission_cents").notNull().default(0),
    status: varchar("status", { length: 16 })
      .$type<ReferralCommissionStatus>()
      .notNull()
      .default("PENDING"),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("saas_affiliate_referrals_aff_idx").on(t.affiliateId, t.status)],
);

// ============================================================================
// Staff OS v2.0 Phase 3: Observability, API Keys, Backups & Releases
// ============================================================================

export type SystemEventCategory =
  | "API_ERROR"
  | "WEBHOOK"
  | "CRON"
  | "SECURITY_ALERT"
  | "AUTH_FAILURE";
export type SystemEventSeverity = "INFO" | "WARNING" | "ERROR" | "CRITICAL";
export type SystemEventStatus = "OPEN" | "ACKNOWLEDGED" | "RESOLVED";

export const saasSystemEvents = pgTable(
  "saas_system_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    category: varchar("category", { length: 32 })
      .$type<SystemEventCategory>()
      .notNull()
      .default("API_ERROR"),
    severity: varchar("severity", { length: 16 })
      .$type<SystemEventSeverity>()
      .notNull()
      .default("INFO"),
    source: varchar("source", { length: 120 }).notNull(),
    message: text("message").notNull(),
    metadataJson: jsonb("metadata_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: varchar("status", { length: 20 })
      .$type<SystemEventStatus>()
      .notNull()
      .default("OPEN"),
    tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("saas_system_events_status_idx").on(t.status, t.severity, t.createdAt)],
);

export const saasApiKeys = pgTable(
  "saas_api_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 120 }).notNull(),
    keyPrefix: varchar("key_prefix", { length: 32 }).notNull(),
    keyHash: varchar("key_hash", { length: 128 }).notNull().unique(),
    scopesJson: jsonb("scopes_json")
      .$type<string[]>()
      .notNull()
      .default(["bookings:read", "clients:read"]),
    rateLimitPerMin: integer("rate_limit_per_min").notNull().default(60),
    isActive: boolean("is_active").notNull().default(true),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("saas_api_keys_tenant_idx").on(t.tenantId, t.isActive)],
);

export const saasBackupSnapshots = pgTable("saas_backup_snapshots", {
  id: uuid("id").defaultRandom().primaryKey(),
  label: varchar("label", { length: 140 }).notNull(),
  type: varchar("type", { length: 20 }).notNull().default("MANUAL"),
  status: varchar("status", { length: 20 }).notNull().default("QUEUED"),
  sizeKb: integer("size_kb").notNull().default(0),
  tablesCount: integer("tables_count").notNull().default(0),
  checksumSha256: varchar("checksum_sha256", { length: 128 }).notNull(),
  archiveBytes: bigint("archive_bytes", { mode: "number" }),
  archiveFormat: varchar("archive_format", { length: 32 }),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  failureCode: varchar("failure_code", { length: 48 }),
  restoreVerifiedAt: timestamp("restore_verified_at", { withTimezone: true }),
  createdByUserId: uuid("created_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const saasReleases = pgTable("saas_releases", {
  id: uuid("id").defaultRandom().primaryKey(),
  version: varchar("version", { length: 32 }).notNull().unique(),
  environment: varchar("environment", { length: 24 }).notNull().default("PRODUCTION"),
  summary: text("summary").notNull(),
  deployedBy: varchar("deployed_by", { length: 120 }).notNull().default("Vorantheus CI"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});













export const clientEmailVerifications = pgTable("client_email_verifications", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  email: varchar("email", { length: 180 }).notNull(),
  nonce: uuid("nonce").notNull(),
  codeHash: varchar("code_hash", { length: 64 }),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
});

export const clientHistoryClaims = pgTable("client_history_claims", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  email: varchar("email", { length: 180 }).notNull(),
  status: varchar("status", { length: 16 }).$type<"PENDING" | "APPROVED" | "REJECTED">().notNull().default("PENDING"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  reviewedByUserId: uuid("reviewed_by_user_id").references(() => users.id, { onDelete: "set null" }),
}, (t) => [
  uniqueIndex("client_history_claims_user_id_client_id_key").on(t.userId, t.clientId),
  index("client_history_claims_tenant_status_idx").on(t.tenantId, t.status),
]);


// A provider-generated checkout identifier is required for safe POS cancellation and settlement.
export const posPaymentLinks = pgTable("pos_payment_links", {
  providerAccountId: uuid("provider_account_id"),
  saleId: uuid("sale_id").primaryKey().references(() => posSales.id, { onDelete: "cascade" }),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  provider: varchar("provider", { length: 20 }).$type<"sandbox" | "stripe" | "mercadopago">().notNull(),
  externalId: varchar("external_id", { length: 180 }).notNull(),
  amountCents: integer("amount_cents").notNull(),
  currency: varchar("currency", { length: 8 }).notNull(),
  cancellationEligible: boolean("cancellation_eligible").notNull().default(false),
  cancelledAt: timestamp("cancelled_at",{withTimezone:true}),
  cancelledByUserId: uuid("cancelled_by_user_id").references(()=>users.id,{onDelete:"set null"}),
  cancellationReason: varchar("cancellation_reason",{length:400}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("pos_payment_links_provider_external_id_key").on(t.provider, t.externalId),
  index("pos_payment_links_tenant_idx").on(t.tenantId),
]);

export const appointmentPaymentLinks=pgTable("appointment_payment_links",{
 providerAccountId:uuid("provider_account_id"),
 appointmentId:uuid("appointment_id").primaryKey().references(()=>appointments.id,{onDelete:"cascade"}),
 tenantId:uuid("tenant_id").notNull().references(()=>tenants.id,{onDelete:"cascade"}),
 provider:varchar("provider",{length:20}).$type<"stripe"|"mercadopago">().notNull(),
 externalId:varchar("external_id",{length:180}).notNull(),checkoutUrl:text("checkout_url").notNull(),
 amountCents:integer("amount_cents").notNull(),currency:varchar("currency",{length:8}).notNull(),
 cancelledAt:timestamp("cancelled_at",{withTimezone:true}),createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[uniqueIndex("appointment_payment_links_provider_external_id_key").on(t.provider,t.externalId),index("appointment_payment_links_tenant_idx").on(t.tenantId)]);
export const paymentReviewCases=pgTable("payment_review_cases",{
 id:uuid("id").defaultRandom().primaryKey(),tenantId:uuid("tenant_id").notNull().references(()=>tenants.id,{onDelete:"cascade"}),
 referenceType:varchar("reference_type",{length:24}).$type<"pos_sale"|"appointment_deposit">().notNull(),referenceId:uuid("reference_id").notNull(),
 kind:varchar("kind",{length:24}).$type<"CANCELLATION"|"REFUND"|"DISCREPANCY">().notNull(),
 status:varchar("status",{length:24}).$type<"REVIEW_REQUIRED"|"REFUND_REQUESTED"|"REFUND_CONFIRMED"|"CANCELLED_CONFIRMED"|"RECONCILED">().notNull(),
 reason:varchar("reason",{length:400}).notNull(),actorUserId:uuid("actor_user_id").references(()=>users.id,{onDelete:"set null"}),
 evidenceJson:jsonb("evidence_json").$type<Record<string,unknown>>().notNull().default({}),
 createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[uniqueIndex("payment_review_cases_tenant_reference_kind_key").on(t.tenantId,t.referenceType,t.referenceId,t.kind),index("payment_review_cases_tenant_status_idx").on(t.tenantId,t.status,t.updatedAt)]);

export const financialEntries = pgTable("financial_entries", {
 providerAccountId:uuid("provider_account_id"),
 id: uuid("id").defaultRandom().primaryKey(),
 tenantId: uuid("tenant_id").notNull(),
 referenceType: varchar("reference_type",{length:24}).$type<"pos_sale"|"appointment_deposit"|"cash_adjustment">().notNull(),
 referenceId: uuid("reference_id").notNull(),
 kind: varchar("kind",{length:20}).$type<"CAPTURE"|"REFUND"|"CASH_ADJUSTMENT">().notNull(),
 method: varchar("method",{length:20}).$type<"CASH"|"CARD"|"stripe"|"mercadopago"|"sandbox">().notNull(),
 amountCents: integer("amount_cents").notNull(),
 currency: varchar("currency",{length:8}).notNull(),
 resourceId: varchar("resource_id",{length:180}).notNull(),
 actorUserId: uuid("actor_user_id"),
 reason: varchar("reason",{length:400}),
 createdAt: timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[uniqueIndex("financial_entries_ref_resource_key").on(t.tenantId,t.referenceType,t.referenceId,t.kind,t.resourceId),index("financial_entries_tenant_time_idx").on(t.tenantId,t.createdAt)]);

export const financialMfaState = pgTable("financial_mfa_state", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  pendingSessionJti: varchar("pending_session_jti", { length: 180 }),
  pendingRotationSecret: text("pending_rotation_secret"),
  pendingExpiresAt: timestamp("pending_expires_at", { withTimezone: true }),
  failedCount: integer("failed_count").notNull().default(0),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull().defaultNow(),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  lastUsedStep: integer("last_used_step"),
});
export const refundExecutionAttempts = pgTable("refund_execution_attempts", {
  providerAccountId: uuid("provider_account_id"),
  id: uuid("id").defaultRandom().primaryKey(),
  caseId: uuid("case_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  referenceType: varchar("reference_type", { length: 24 }).$type<"pos_sale" | "appointment_deposit">().notNull(),
  referenceId: uuid("reference_id").notNull(),
  actorUserId: uuid("actor_user_id").notNull(),
  provider: varchar("provider", { length: 20 }).$type<"stripe" | "mercadopago">().notNull(),
  paymentId: varchar("payment_id", { length: 180 }).notNull(),
  amountCents: integer("amount_cents").notNull(),
  baselineCents: integer("baseline_cents").notNull(),
  currency: varchar("currency", { length: 8 }).notNull(),
  state: varchar("state", { length: 20 }).$type<"DISPATCHING" | "SUBMITTED" | "UNCERTAIN" | "CONFIRMED">().notNull(),
  providerRefundId: varchar("provider_refund_id", { length: 180 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [
  uniqueIndex("refund_execution_attempts_case_id_baseline_cents_key").on(t.caseId, t.baselineCents),
  index("refund_execution_tenant_time_idx").on(t.tenantId, t.createdAt),
]);

export const financialRecoveryCodes = pgTable("financial_recovery_codes", {
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  codeHash: varchar("code_hash", { length: 64 }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.userId, t.codeHash] })]);

export const tenantPaymentAccounts = pgTable("tenant_payment_accounts", {
 id: uuid("id").defaultRandom().primaryKey(),
 tenantId: uuid("tenant_id").notNull().references(()=>tenants.id, {onDelete:"restrict"}),
 provider: varchar("provider",{length:20}).$type<"stripe"|"mercadopago">().notNull(),
 remoteAccountId: varchar("remote_account_id",{length:180}).notNull(),
 applicationId: varchar("application_id",{length:180}).notNull(),
 liveMode: boolean("live_mode").notNull(),
 accessCiphertext: text("access_ciphertext"),
 refreshState: varchar("refresh_state",{length:16}).$type<"IDLE"|"IN_FLIGHT"|"RECONNECT">().notNull().default("IDLE"),
 credentialGeneration: integer("credential_generation").notNull().default(0),
 refreshStartedAt: timestamp("refresh_started_at",{withTimezone:true}),
 healthStatus: varchar("health_status",{length:24}).$type<"UNKNOWN"|"HEALTHY"|"CHECK_FAILED"|"RECONNECT_REQUIRED"|"EXPIRING">().notNull().default("UNKNOWN"),
 healthCheckedAt: timestamp("health_checked_at",{withTimezone:true}),
 expiresAt: timestamp("expires_at",{withTimezone:true}),
 selected: boolean("selected").notNull().default(false),
 ready: boolean("ready").notNull().default(false),
 verifiedAt: timestamp("verified_at",{withTimezone:true}).notNull().defaultNow(),
 createdAt: timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[uniqueIndex("tenant_payment_accounts_tenant_id_provider_key").on(t.tenantId,t.provider),uniqueIndex("tenant_payment_accounts_provider_remote_account_id_key").on(t.provider,t.remoteAccountId)]);
export const paymentOauthStates = pgTable("payment_oauth_states", {
 tenantId: uuid("tenant_id").notNull().references(()=>tenants.id,{onDelete:"cascade"}),
 provider: varchar("provider",{length:20}).$type<"stripe"|"mercadopago">().notNull(),
 actorUserId: uuid("actor_user_id").notNull(),
 sessionJti: varchar("session_jti",{length:180}).notNull(),
 stateHash: varchar("state_hash",{length:64}).notNull().unique(),
 verifierCiphertext: text("verifier_ciphertext"),
 liveMode: boolean("live_mode").notNull(),
 expiresAt: timestamp("expires_at",{withTimezone:true}).notNull(),
 consumedAt: timestamp("consumed_at",{withTimezone:true}),
},t=>[primaryKey({columns:[t.tenantId,t.provider]})]);

export const paymentWebhookJobs = pgTable("payment_webhook_jobs", {
 id: uuid("id").defaultRandom().primaryKey(),
 provider: varchar("provider",{length:20}).$type<"stripe"|"mercadopago">().notNull(),
 providerAccountId: uuid("provider_account_id"),
 tenantId: uuid("tenant_id"),
 deliveryKey: varchar("delivery_key",{length:64}).notNull().unique(),
 eventJson: jsonb("event_json").notNull(),
 status: varchar("status",{length:12}).$type<"PENDING"|"RUNNING"|"DONE"|"DEAD">().notNull().default("PENDING"),
 attempts: integer("attempts").notNull().default(0),
 nextAttemptAt: timestamp("next_attempt_at",{withTimezone:true}).notNull().defaultNow(),
 leaseId: uuid("lease_id"),
 leaseUntil: timestamp("lease_until",{withTimezone:true}),
 lastHttpStatus: integer("last_http_status"),
 createdAt: timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
 updatedAt: timestamp("updated_at",{withTimezone:true}).notNull().defaultNow(),
});

// Internal unpaid product holds. Not exposed through the public API until payment lifecycle is integrated.
export const bookingProductHolds = pgTable("booking_product_holds", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  appointmentId: uuid("appointment_id").notNull().references(() => appointments.id, { onDelete: "restrict" }),
  requestId: uuid("request_id").notNull(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  currency: varchar("currency", { length: 8 }).notNull(),
  totalCents: integer("total_cents").notNull(),
  state: varchar("state", { length: 16 }).$type<"HELD" | "RELEASED" | "CHECKOUT" | "CLOSED">().notNull().default("HELD"),
  saleId: uuid("sale_id").references(() => posSales.id, { onDelete: "restrict" }).unique(),
  checkoutStatus: varchar("checkout_status", { length: 16 }).$type<"NONE" | "READY" | "CREATING" | "LINKED" | "REVIEW">().notNull().default("NONE"),
  providerAccountId: uuid("provider_account_id").references(() => tenantPaymentAccounts.id, { onDelete: "restrict" }),
  provider: varchar("provider", { length: 20 }).$type<"stripe" | "mercadopago">(),
  checkoutStartedAt: timestamp("checkout_started_at", { withTimezone: true }),
  fulfilledAt: timestamp("fulfilled_at", { withTimezone: true }),
  fulfilledBy: uuid("fulfilled_by").references(() => users.id, { onDelete: "set null" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  releasedAt: timestamp("released_at", { withTimezone: true }),
}, t => [
  uniqueIndex("booking_product_holds_appointment_id_request_id_key").on(t.appointmentId, t.requestId),
  index("booking_product_holds_expiry_idx").on(t.state, t.expiresAt),
]);

export const bookingProductHoldItems = pgTable("booking_product_hold_items", {
  holdId: uuid("hold_id").notNull().references(() => bookingProductHolds.id, { onDelete: "cascade" }),
  productId: uuid("product_id").notNull().references(() => inventoryProducts.id, { onDelete: "restrict" }),
  productName: varchar("product_name", { length: 140 }).notNull(),
  quantity: integer("quantity").notNull(),
  unitPriceCents: integer("unit_price_cents").notNull(),
}, t => [primaryKey({ columns: [t.holdId, t.productId] })]);

export const legalDocuments = pgTable("legal_documents", {
  id: uuid("id").defaultRandom().primaryKey(),
  kind: varchar("kind", {length:16}).$type<"TERMS"|"PRIVACY">().notNull(),
  version: integer("version").notNull(),
  title: varchar("title", {length:160}).notNull(),
  body: text("body").notNull(),
  contentHash: varchar("content_hash", {length:64}).notNull(),
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at",{withTimezone:true}).defaultNow().notNull(),
  publishedAt: timestamp("published_at",{withTimezone:true}),
  publishedBy: uuid("published_by"),
  reviewReference: varchar("review_reference",{length:200}),
}, t=>[uniqueIndex("legal_documents_kind_version_key").on(t.kind,t.version)]);
export const legalAcceptances = pgTable("legal_acceptances", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull(),
  tenantId: uuid("tenant_id"),
  documentId: uuid("document_id").notNull().references(()=>legalDocuments.id),
  contentHash: varchar("content_hash",{length:64}).notNull(),
  action: varchar("action",{length:24}).$type<"ACCEPT_TERMS"|"ACK_PRIVACY"|"MARKETING_OPT_IN"|"MARKETING_OPT_OUT">().notNull(),
  source: varchar("source",{length:16}).$type<"SIGNUP"|"ACCOUNT">().notNull(),
  requestId: uuid("request_id").notNull(),
  createdAt: timestamp("created_at",{withTimezone:true}).defaultNow().notNull(),
});
