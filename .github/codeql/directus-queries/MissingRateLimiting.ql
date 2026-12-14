/**
 * @name Missing rate limiting
 * @description The stock js/missing-rate-limiting query, which also recognises
 *              this fork's own limiter middleware.
 * @kind problem
 * @problem.severity warning
 * @security-severity 7.5
 * @precision high
 * @id js/missing-rate-limiting-scalabus
 * @tags security
 *       external/cwe/cwe-770
 *       external/cwe/cwe-307
 *       external/cwe/cwe-400
 */

import javascript
import semmle.javascript.security.dataflow.MissingRateLimiting
import semmle.javascript.RestrictedLocations

/**
 * A limiter imported from this fork's middleware, on by default.
 *
 * The stock model of rate-limiter-flexible wants `consume(req.<prop>)` called
 * in the route handler itself on a `new RateLimiter*()`; these middlewares
 * call it through a helper, on `getIPFromReq(req)`, on a `createRateLimiter()`
 * instance. `rateLimiter` and `rateLimiterGlobal` stay out: they are off by
 * default, so a route behind them only is not limited.
 */
class ScalabusDefaultOnRateLimiter extends RateLimitingMiddleware {
  ScalabusDefaultOnRateLimiter() {
    exists(ImportDeclaration importDeclaration, ImportSpecifier importSpecifier |
      importSpecifier = importDeclaration.getASpecifier() and
      (
        importDeclaration.getImportedPath().getValue().matches("%/middleware/rate-limiter-auth.js") and
        importSpecifier.getImportedName() = ["default", "checkCallbackRateLimit"]
        or
        importDeclaration.getImportedPath().getValue().matches("%/middleware/rate-limiter-registration.js") and
        importSpecifier.getImportedName() = ["default", "checkRegistrationCallbackLimit"]
      ) and
      this.flowsToExpr(importSpecifier.getLocal().getVariable().getAnAccess())
    )
  }
}

from
  Routing::Node useSite, ExpensiveRouteHandler r, string explanation, DataFlow::Node reference,
  string referenceLabel
where
  useSite = Routing::getNode(r).getRouteInstallation() and
  r.explain(explanation, reference, referenceLabel) and
  not useSite.isGuardedByNode(any(RateLimitingMiddleware m).getRoutingNode())
select useSite, "This route handler " + explanation + ", but is not rate-limited.", reference,
  referenceLabel
