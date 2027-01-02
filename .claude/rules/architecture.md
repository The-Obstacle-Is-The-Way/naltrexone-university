---
paths:
  - "src/**"
---

# Clean Architecture Rules

## Layer boundaries (dependencies point inward ONLY)

```text
src/domain/        -> ZERO external imports. Pure business logic.
src/application/   -> Depends only on domain. Use cases + port interfaces.
src/adapters/      -> Depends on application. Repos, gateways, controllers.
app/, lib/, db/    -> Outermost layer. Next.js framework code.
```

Files in `src/adapters/controllers/` are entry points, where dependencies are resolved ([ADR-007](../../docs/adr/adr-007-dependency-injection.md)). So they may also import `lib/` at runtime, such as the container's loader, the logger and the report of a refused request. Keep each one behind an option, so that a caller with dependencies of its own can replace it.

## SOLID Principles

- **Single Responsibility:** Each module has one reason to change
- **Open/Closed:** Open for extension, closed for modification
- **Liskov Substitution:** Implementations are swappable
- **Interface Segregation:** Small, specific interfaces
- **Dependency Inversion:** Depend on abstractions (ports), not concretions

## Key patterns

- **Constructor injection** for all dependencies (no global singletons)
- **Composition root** at entry points (Server Actions, Route Handlers)
- **Repository pattern** for data access (ports in application, implementations in adapters)
- **ApplicationError** with typed error codes for all error handling
- **Fakes over mocks** in tests (in-memory implementations of ports)

## What a page sends

- A request's type comes from its input check: `createAction` takes it from the schema, and `RequestOf<typeof action>` names it. So a call that leaves out a field that is always required, or sends a value of another type, does not compile. Other mistakes still do. To the compiler any text is an ID, and a field that is needed only beside another is optional. A form can leave any field out, because `FormData` has no types. And a wrong name for an optional field passes where the request is described by hand, spread, or returned from a callback: give it this type there too. Don't type a request `unknown`, and don't begin a check with `z.preprocess`, which hides its type. In a test that sends something wrong on purpose, say what with `@ts-expect-error`.
- A `VALIDATION_ERROR` without a `details.reason` means that our page sent something wrong. If the visitor is signed in, it can alert the owner, within the [alerts' limits](../../docs/architecture/observability.md#operational-alerts). If a correct page can meet the refusal, give the error a reason.
- Asking a page for more, or for something else? Pages already open still send the old shape: see [input compatibility](../../docs/guides/release/promote-to-production.md#input-compatibility).

## SDK method extraction

When extracting SDK methods into variables (Stripe, Clerk, etc.), always `.bind()` to preserve `this` context. SDK internals use `this._makeRequest()` — detaching loses it.

```typescript
// WRONG — loses this, crashes at runtime
const list = stripe.subscriptions?.list;

// RIGHT — preserves this binding
const list = stripe.subscriptions?.list?.bind(stripe.subscriptions);
```

Unit tests with `vi.fn()` mocks will NOT catch this — they have no `this` dependency.

## Domain entity purity

- Domain entities (`User`, `Subscription`, `Question`) have NO vendor identifiers
- External IDs (Clerk user ID, Stripe subscription ID) exist ONLY in the persistence layer
- Use `SubscriptionPlan` (monthly/annual) in domain, not Stripe price IDs

## Shared types

Before creating new types, check:
- `src/adapters/shared/` for shared adapter types
- `src/application/ports/` for port interfaces
- `src/application/test-helpers/fakes/` for existing fakes

## ADRs: `docs/adr/` (`docs/adr/README.md` lists each ADR and its status)
