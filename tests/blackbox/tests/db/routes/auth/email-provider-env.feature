Feature: The password login is the email provider, listed like any other

  - The password login is the provider "email": an instance offers it only
    when AUTH_PROVIDERS lists it with AUTH_EMAIL_PROTOCOL "password", and logs
    in through it at /auth/login/email.
  - An instance starts from the shared environment, which lists
    AUTH_PROVIDERS "email,saml". The variables a scenario lists override it.
  - An instance logs JSON lines (LOG_STYLE raw): an errors cell lists every
    message it logs at the error level, in their order.
  - A request authenticates as nobody. A response cell states the keys it
    checks.
  - A Given request goes to the shared instance as the admin. Public
    registration is a setting every instance shares: the feature puts it back
    as it found it once its scenarios ran.
  - An instance with the presets bundle installed loads the package
    "@scalabus/auth-provider-presets", which brings the presets "google":
    PROTOCOL "openid", ISSUER_URL "https://accounts.google.com", LABEL
    "Google", ICON "google"; and "discord" (point 133 A): PROTOCOL "oauth2",
    the discord.com endpoints, SCOPE "identify email", IDENTIFIER_KEY "id",
    EMAIL_KEY "email", EMAIL_VERIFIED_KEY "verified", LABEL "Discord", ICON
    "discord"; and "github" (point 182 A), which reads the verified address from
    EMAILS_URL "https://api.github.com/user/emails". A variable the env sets
    wins over the preset's.
  - The protocols oauth2, openid, ldap and saml come from their bundles,
    "@scalabus/auth-protocol-<name>": an instance loads them unless a scenario
    says no protocol bundle is installed. Core keeps "password" alone.
  - The image's bundles are the packages that
    packages/core-extensions/image-bundles.json lists: the bundles the Docker
    image ships. An instance with no other protocol bundle loads them alone.
  - An instance with the ldap preset bundle installed loads the package
    "ldap-preset-probe", which brings the preset "corp-ldap": PROTOCOL "ldap",
    CLIENT_URL "ldap://127.0.0.1:1".
  - An instance with "a preset bundle brings the preset" installed loads a
    bundle bringing that preset alone, whose variables are the table's: each
    value cell reads as YAML, so 'false' is a string and false a boolean.
  - A warnings cell lists every message an instance logs at the warn level
    from the step before the Then, in their order.
  - A directus_settings row sets the settings every instance shares, put back
    once the scenarios ran like a Given request's.

  Scenario: the email provider is listed like the others, and /auth/login is gone
    When an instance starts with these variables:
      | variable       | value      |
      | AUTH_PROVIDERS | email,saml |
    Then these requests get these responses:
      | request           | response                                        |
      | method: GET       | code: 200                                       |+
      | path: /auth       | body:                                           |
      |                   |   data:                                         |
      |                   |     - name: email                               |
      |                   |       protocol: password                        |
      |                   |     - name: saml                                |
      |                   |       protocol: saml                            |
      | method: POST      | code: 404                                       |+
      | path: /auth/login | body:                                           |
      | payload:          |   errors:                                       |
      |   email: a@b.test |     - message: Route /auth/login doesn't exist. |
      |   password: any   |       extensions:                               |
      |                   |         code: ROUTE_NOT_FOUND                   |

  Scenario: an instance whose AUTH_PROVIDERS is empty keeps the password login
    When an instance starts with these variables:
      | variable       | value |
      | AUTH_PROVIDERS |       |
    Then these requests get these responses:
      | request                 | response                                 |
      | method: GET             | code: 200                                |+
      | path: /auth             | body:                                    |
      |                         |   data:                                  |
      |                         |     - name: email                        |
      |                         |       protocol: password                 |
      | method: POST            | code: 401                                |+
      | path: /auth/login/email | body:                                    |
      | payload:                |   errors:                                |
      |   email: a@example.com  |     - message: Invalid user credentials. |
      |   password: any         |       extensions:                        |
      |                         |         code: INVALID_CREDENTIALS        |

  Scenario: an instance reads each provider AUTH_PROVIDERS lists trimmed
    When an instance starts with these variables:
      | variable       | value       |
      | AUTH_PROVIDERS | saml, email |
    Then these requests get these responses:
      | request                 | response                                 |
      | method: GET             | code: 200                                |+
      | path: /auth             | body:                                    |
      |                         |   data:                                  |
      |                         |     - name: saml                         |
      |                         |       protocol: saml                     |
      |                         |     - name: email                        |
      |                         |       protocol: password                 |
      | method: POST            | code: 401                                |+
      | path: /auth/login/email | body:                                    |
      | payload:                |   errors:                                |
      |   email: a@example.com  |     - message: Invalid user credentials. |
      |   password: any         |       extensions:                        |
      |                         |         code: INVALID_CREDENTIALS        |

  Scenario: an instance whose AUTH_PROVIDERS leaves email out has no password login
    Given these requests are sent:
      | request                     | response  |
      | method: PATCH               | code: 200 |+
      | path: /settings             |           |
      | payload:                    |           |
      |   public_registration: true |           |
    When an instance starts with these variables:
      | variable                             | value |
      | AUTH_PROVIDERS                       | saml  |
      | AUTH_EMAIL_ALLOW_PUBLIC_REGISTRATION | true  |
    Then these requests get these responses:
      | request                     | response                                |
      | method: POST                | code: 404                               |+
      | path: /auth/login/email     | body:                                   |
      | payload:                    |   errors:                               |
      |   email: a@b.test           |     - message: >-                       |
      |   password: any             |         Route /auth/login/email doesn't |
      |                             |         exist.                          |
      |                             |       extensions:                       |
      |                             |         code: ROUTE_NOT_FOUND           |
      | method: POST                | code: 403                               |+
      | path: /users/register/email | body:                                   |
      | payload:                    |   errors:                               |
      |   email: a@example.com      |     - message: >-                       |
      |   password: any-password    |         Public registration is disabled |

  Scenario: an instance whose email provider is not password refuses to start
    When an instance starts with these variables:
      | variable            | value |
      | AUTH_EMAIL_PROTOCOL | saml  |
    Then it exits with code 1, logging these errors:
      | errors                                                      |
      | - >-                                                        |+
      |   "AUTH_EMAIL_PROTOCOL" is "saml", which is not "password": |
      |   the "email" provider logs in with a password.             |

  Scenario: an instance whose email provider names a preset refuses to start
    Given the presets bundle is installed
    When an instance starts with these variables:
      | variable          | value  |
      | AUTH_EMAIL_PRESET | google |
    Then it exits with code 1, logging these errors:
      | errors                                                       |
      | - >-                                                         |+
      |   "AUTH_EMAIL_PRESET" is "google": the "email" provider logs |
      |   in with a password and takes no preset, unset it.          |

  Scenario: an instance whose email provider keeps the local protocol refuses to start
    When an instance starts with these variables:
      | variable            | value |
      | AUTH_EMAIL_PROTOCOL | local |
    Then it exits with code 1, logging these errors:
      | errors                                                  |
      | - >-                                                    |+
      |   "AUTH_EMAIL_PROTOCOL" is "local": the protocol is now |
      |   "password", rename it.                                |

  Scenario: an instance that sets the AUTH_<P>_DRIVER of upstream refuses to start
    When an instance starts with these variables:
      | variable           | value  |
      | AUTH_PROVIDERS     | google |
      | AUTH_GOOGLE_DRIVER | openid |
    Then it exits with code 1, logging these errors:
      | errors                                                       |
      | - >-                                                         |+
      |   "AUTH_GOOGLE_DRIVER" is now "AUTH_GOOGLE_PROTOCOL", rename |
      |   it.                                                        |

  Scenario: an instance whose AUTH_PROVIDERS lists default refuses to start
    When an instance starts with these variables:
      | variable       | value         |
      | AUTH_PROVIDERS | email,default |
    Then it exits with code 1, logging these errors:
      | errors                                                        |
      | - >-                                                          |+
      |   "AUTH_PROVIDERS" lists "default", which this build does not |
      |   read: the password login is "email".                        |

  Scenario: an instance that sets AUTH_DISABLE_DEFAULT refuses to start
    When an instance starts with these variables:
      | variable             | value |
      | AUTH_DISABLE_DEFAULT | true  |
    Then it exits with code 1, logging these errors:
      | errors                                                       |
      | - >-                                                         |+
      |   "AUTH_DISABLE_DEFAULT" Environment Variable is true, which |
      |   this build does not read: leave "email" out of             |
      |   AUTH_PROVIDERS. Unset it.                                  |

  Scenario: an instance that sets AUTH_DEFAULT_ALLOW_PUBLIC_REGISTRATION refuses to start
    When an instance starts with these variables:
      | variable                               | value |
      | AUTH_DEFAULT_ALLOW_PUBLIC_REGISTRATION | false |
    Then it exits with code 1, logging these errors:
      | errors                                                          |
      | - >-                                                            |+
      |   "AUTH_DEFAULT_ALLOW_PUBLIC_REGISTRATION" Environment Variable |
      |   is false, which this build does not read: rename it           |
      |   AUTH_EMAIL_ALLOW_PUBLIC_REGISTRATION.                         |

  Scenario: an instance whose AUTH_<P>_PROTOCOL names no protocol refuses to start
    When an instance starts with these variables:
      | variable             | value  |
      | AUTH_PROVIDERS       | google |
      | AUTH_GOOGLE_PROTOCOL | OpenID |
    Then it exits with code 1, logging these errors:
      | errors                                                          |
      | - >-                                                            |+
      |   "AUTH_GOOGLE_PROTOCOL" is "OpenID", which no protocol is: use |
      |   one of "ldap", "oauth2", "openid", "password", "saml".        |

  Scenario: an instance listing a provider with no AUTH_<P>_PROTOCOL refuses to start
    When an instance starts with these variables:
      | variable       | value  |
      | AUTH_PROVIDERS | google |
    Then it exits with code 1, logging these errors:
      | errors                                                      |
      | - >-                                                        |+
      |   AUTH_PROVIDERS lists "google", but "AUTH_GOOGLE_PROTOCOL" |
      |   is not set.                                               |

  Scenario: an instance takes the protocol of the preset AUTH_<P>_PRESET names
    Given the presets bundle is installed
    When an instance starts with these variables:
      | variable                                  | value              |
      | AUTH_PROVIDERS                            | email,google       |
      | AUTH_GOOGLE_PRESET                        | google             |
      | AUTH_GOOGLE_ISSUER_URL                    | http://127.0.0.1:1 |
      | AUTH_GOOGLE_CLIENT_ID                     | google-client      |
      | AUTH_GOOGLE_CLIENT_SECRET                 | google-secret      |
      | AUTH_GOOGLE_ISSUER_DISCOVERY_MUST_SUCCEED | false              |
    Then these requests get these responses:
      | request     | response                 |
      | method: GET | code: 200                |+
      | path: /auth | body:                    |
      |             |   data:                  |
      |             |     - name: email        |
      |             |       protocol: password |
      |             |     - name: google       |
      |             |       protocol: openid   |
      |             |       label: Google      |
      |             |       icon: google       |

  Scenario: an instance keeps a variable the env sets over its preset's
    Given the presets bundle is installed
    When an instance starts with these variables:
      | variable                                  | value              |
      | AUTH_PROVIDERS                            | email,google       |
      | AUTH_GOOGLE_PRESET                        | google             |
      | AUTH_GOOGLE_LABEL                         | Work account       |
      | AUTH_GOOGLE_ISSUER_URL                    | http://127.0.0.1:1 |
      | AUTH_GOOGLE_CLIENT_ID                     | google-client      |
      | AUTH_GOOGLE_CLIENT_SECRET                 | google-secret      |
      | AUTH_GOOGLE_ISSUER_DISCOVERY_MUST_SUCCEED | false              |
    Then these requests get these responses:
      | request     | response                  |
      | method: GET | code: 200                 |+
      | path: /auth | body:                     |
      |             |   data:                   |
      |             |     - name: email         |
      |             |       protocol: password  |
      |             |     - name: google        |
      |             |       protocol: openid    |
      |             |       label: Work account |
      |             |       icon: google        |

  Scenario: an instance mounts the routes of a provider its preset gives a protocol
    Given the presets bundle is installed
    When an instance starts with these variables:
      | variable                                  | value              |
      | AUTH_PROVIDERS                            | email,google       |
      | AUTH_GOOGLE_PRESET                        | google             |
      | AUTH_GOOGLE_ISSUER_URL                    | http://127.0.0.1:1 |
      | AUTH_GOOGLE_CLIENT_ID                     | google-client      |
      | AUTH_GOOGLE_CLIENT_SECRET                 | google-secret      |
      | AUTH_GOOGLE_ISSUER_DISCOVERY_MUST_SUCCEED | false              |
    Then these requests get these responses:
      | request                           | response                            |
      | method: GET                       | code: 302                           |+
      | path: /auth/login/google          |                                     |
      | method: GET                       | code: 403                           |+
      | path: /users/me/identities/google | body:                               |
      |                                   |   errors:                           |
      |                                   |     - message: >-                   |
      |                                   |         Linking an identity         |
      |                                   |         requires a logged-in        |
      |                                   |         session                     |

  Scenario: an instance whose AUTH_<P>_PRESET names no preset refuses to start
    Given the presets bundle is installed
    When an instance starts with these variables:
      | variable           | value        |
      | AUTH_PROVIDERS     | email,google |
      | AUTH_GOOGLE_PRESET | gogle        |
    Then it exits with code 1, logging these errors:
      | errors                                                      |
      | - >-                                                        |+
      |   "AUTH_GOOGLE_PRESET" is "gogle", which no preset is: use  |
      |   one of "google", "discord", "github".                     |

  Scenario: an instance with no protocol bundle refuses the oauth2 protocol
    Given no protocol bundle is installed
    When an instance starts with these variables:
      | variable          | value     |
      | AUTH_PROVIDERS    | email,hub |
      | AUTH_HUB_PROTOCOL | oauth2    |
    Then it exits with code 1, logging these errors:
      | errors                                                       |
      | - >-                                                         |+
      |   "AUTH_HUB_PROTOCOL" is "oauth2", which no protocol is: use |
      |   one of "password".                                         |

  Scenario: an instance with no protocol bundle keeps the password login
    Given no protocol bundle is installed
    When an instance starts with these variables:
      | variable       | value |
      | AUTH_PROVIDERS | email |
    Then these requests get these responses:
      | request                 | response                                 |
      | method: GET             | code: 200                                |+
      | path: /auth             | body:                                    |
      |                         |   data:                                  |
      |                         |     - name: email                        |
      |                         |       protocol: password                 |
      | method: POST            | code: 401                                |+
      | path: /auth/login/email | body:                                    |
      | payload:                |   errors:                                |
      |   email: a@example.com  |     - message: Invalid user credentials. |
      |   password: any         |       extensions:                        |
      |                         |         code: INVALID_CREDENTIALS        |

  Scenario: an instance refuses an email provider off password before its database
    When an instance starts with these variables:
      | variable            | value  |
      | DB_PORT             | 1      |
      | AUTH_EMAIL_PROTOCOL | openid |
    Then it exits with code 1, logging these errors:
      | errors                                                        |
      | - >-                                                          |+
      |   "AUTH_EMAIL_PROTOCOL" is "openid", which is not "password": |
      |   the "email" provider logs in with a password.               |

  Scenario: an instance whose preset gives ldap it did not allow refuses to start
    Given the ldap preset bundle is installed
    When an instance starts with these variables:
      | variable         | value      |
      | AUTH_PROVIDERS   | email,corp |
      | AUTH_CORP_PRESET | corp-ldap  |
    Then it exits with code 1, logging these errors:
      | errors                                                           |
      | - >-                                                             |+
      |   "AUTH_CORP_PROTOCOL" Environment Variable is "ldap", a feature |
      |   out of the tested scope (#619): add "ldap" to                  |
      |   OUT_OF_SCOPE_FEATURES_ALLOWED to run it untested.              |

  Scenario: an instance whose attempts window never ends refuses to start (323 A)
    When an instance starts with these variables:
      | variable                | value |
      | ACCOUNT_ATTEMPTS_WINDOW | 0     |
    Then it exits with code 1, logging these errors:
      | errors                                                        |
      | - >-                                                          |+
      |   "ACCOUNT_ATTEMPTS_WINDOW" Environment Variable is "0",      |
      |   which is not a duration from 1s to 24d.                     |

  Scenario: an instance whose support address is no address refuses to start (322 A)
    When an instance starts with these variables:
      | variable        | value             |
      | SUPPORT_ADDRESS | hello example.com |
    Then it exits with code 1, logging these errors:
      | errors                                                       |
      | - 'SUPPORT_ADDRESS is no email address: "hello example.com"' |

  Scenario: an instance with the image's bundles alone refuses the saml protocol
    Given no protocol bundle is installed besides the image's
    When an instance starts with these variables:
      | variable           | value      |
      | AUTH_PROVIDERS     | email,corp |
      | AUTH_CORP_PROTOCOL | saml       |
    Then it exits with code 1, logging these errors:
      | errors                                                      |
      | - >-                                                        |+
      |   "AUTH_CORP_PROTOCOL" is "saml", which no protocol is: use |
      |   one of "oauth2", "openid", "password".                    |

  Scenario: an instance with the image's bundles alone lists an oauth2 provider
    Given no protocol bundle is installed besides the image's
    When an instance starts with these variables:
      | variable                        | value                        |
      | AUTH_PROVIDERS                  | email,hub                    |
      | AUTH_HUB_PROTOCOL               | oauth2                       |
      | AUTH_HUB_CLIENT_ID              | hub-client                   |
      | AUTH_HUB_CLIENT_SECRET          | hub-secret                   |
      | AUTH_HUB_AUTHORIZE_URL          | http://127.0.0.1:1/authorize |
      | AUTH_HUB_ACCESS_URL             | http://127.0.0.1:1/token     |
      | AUTH_HUB_PROFILE_URL            | http://127.0.0.1:1/userinfo  |
      | AUTH_HUB_REQUIRE_VERIFIED_EMAIL | false                        |
    Then these requests get these responses:
      | request     | response                 |
      | method: GET | code: 200                |+
      | path: /auth | body:                    |
      |             |   data:                  |
      |             |     - name: email        |
      |             |       protocol: password |
      |             |     - name: hub          |
      |             |       protocol: oauth2   |

  Scenario: an instance with the image's bundles alone takes the google preset
    Given no protocol bundle is installed besides the image's
    When an instance starts with these variables:
      | variable                                  | value              |
      | AUTH_PROVIDERS                            | email,google       |
      | AUTH_GOOGLE_PRESET                        | google             |
      | AUTH_GOOGLE_ISSUER_URL                    | http://127.0.0.1:1 |
      | AUTH_GOOGLE_CLIENT_ID                     | google-client      |
      | AUTH_GOOGLE_CLIENT_SECRET                 | google-secret      |
      | AUTH_GOOGLE_ISSUER_DISCOVERY_MUST_SUCCEED | false              |
    Then these requests get these responses:
      | request     | response                 |
      | method: GET | code: 200                |+
      | path: /auth | body:                    |
      |             |   data:                  |
      |             |     - name: email        |
      |             |       protocol: password |
      |             |     - name: google       |
      |             |       protocol: openid   |
      |             |       label: Google      |
      |             |       icon: google       |

  Scenario: an instance refuses an empty AUTH_<P>_PROTOCOL beside a preset
    Given the presets bundle is installed
    When an instance starts with these variables:
      | variable             | value        |
      | AUTH_PROVIDERS       | email,google |
      | AUTH_GOOGLE_PRESET   | google       |
      | AUTH_GOOGLE_PROTOCOL |              |
    Then it exits with code 1, logging these errors:
      | errors                                                  |
      | - >-                                                    |+
      |   "AUTH_GOOGLE_PROTOCOL" is empty: unset it to take the |
      |   protocol of its preset "google".                      |

  Scenario: an instance casts the strings of a preset like the env's
    Given a preset bundle brings the preset "corp":
      | variable                  | value   |
      | PROTOCOL                  | openid  |
      | ALLOW_PUBLIC_REGISTRATION | 'false' |
    And these directus_settings rows:
      | id | public_registration |
      | 1  | true                |
    When an instance starts with these variables:
      | variable                                | value              |
      | AUTH_PROVIDERS                          | email,corp         |
      | AUTH_CORP_PRESET                        | corp               |
      | AUTH_CORP_ISSUER_URL                    | http://127.0.0.1:1 |
      | AUTH_CORP_CLIENT_ID                     | corp-client        |
      | AUTH_CORP_CLIENT_SECRET                 | corp-secret        |
      | AUTH_CORP_ISSUER_DISCOVERY_MUST_SUCCEED | false              |
    Then these requests get these responses:
      | request     | response                             |
      | method: GET | code: 200                            |+
      | path: /auth | body:                                |
      |             |   data:                              |
      |             |     - name: email                    |
      |             |       allowPublicRegistration: true  |
      |             |     - name: corp                     |
      |             |       allowPublicRegistration: false |

  Scenario: an instance prefixes its sso log lines with protocol and provider
    Given the presets bundle is installed
    When an instance starts with these variables:
      | variable                                  | value              |
      | AUTH_PROVIDERS                            | email,google       |
      | AUTH_GOOGLE_PRESET                        | google             |
      | AUTH_GOOGLE_ISSUER_URL                    | http://127.0.0.1:1 |
      | AUTH_GOOGLE_CLIENT_ID                     | google-client      |
      | AUTH_GOOGLE_CLIENT_SECRET                 | google-secret      |
      | AUTH_GOOGLE_ISSUER_DISCOVERY_MUST_SUCCEED | false              |
    And the callback of the provider "google" gets a cookie it cannot verify
    Then the instance logs these warnings:
      | warnings                                            |
      | - "[openid:google] Couldn't verify the flow cookie" |

  Scenario: an instance that lists the mail-link provider refuses to start
    When an instance starts with these variables:
      | variable       | value           |
      | AUTH_PROVIDERS | email,mail-link |
    Then it exits with code 1, logging these errors:
      | errors                                                           |
      | - >-                                                             |+
      |   "AUTH_PROVIDERS" lists "mail-link", the kind of the identity a |
      |   mailed link writes: name the provider otherwise.               |

  Scenario: an instance whose preset gives no protocol refuses to start
    Given a preset bundle brings the preset "corp":
      | variable | value |
      | LABEL    | Corp  |
    When an instance starts with these variables:
      | variable         | value      |
      | AUTH_PROVIDERS   | email,corp |
      | AUTH_CORP_PRESET | corp       |
    Then it exits with code 1, logging these errors:
      | errors                                                              |
      | - >-                                                                |+
      |   AUTH_PROVIDERS lists "corp", but neither "AUTH_CORP_PROTOCOL" nor |
      |   its preset "corp" is set to a protocol.                           |

  Scenario: an instance with no preset bundle refuses any AUTH_<P>_PRESET
    When an instance starts with these variables:
      | variable           | value        |
      | AUTH_PROVIDERS     | email,google |
      | AUTH_GOOGLE_PRESET | google       |
    Then it exits with code 1, logging these errors:
      | errors                                                               |
      | - >-                                                                 |+
      |   "AUTH_GOOGLE_PRESET" is "google", which no preset is: no extension |
      |   brings one.                                                        |

  Scenario: an instance whose oauth2 provider tells no verified email refuses to start
    When an instance starts with these variables:
      | variable               | value                        |
      | AUTH_PROVIDERS         | email,hub                    |
      | AUTH_HUB_PROTOCOL      | oauth2                       |
      | AUTH_HUB_CLIENT_ID     | hub-client                   |
      | AUTH_HUB_CLIENT_SECRET | hub-secret                   |
      | AUTH_HUB_AUTHORIZE_URL | http://127.0.0.1:1/authorize |
      | AUTH_HUB_ACCESS_URL    | http://127.0.0.1:1/token     |
      | AUTH_HUB_PROFILE_URL   | http://127.0.0.1:1/profile   |
    Then it exits with code 1, logging these errors:
      | errors                                                               |
      | - >-                                                                 |+
      |   "AUTH_HUB_REQUIRE_VERIFIED_EMAIL" is true by default, but provider |
      |   "hub" (oauth2) can't tell a verified email: set                    |
      |   "AUTH_HUB_EMAIL_VERIFIED_KEY", or set                              |
      |   "AUTH_HUB_REQUIRE_VERIFIED_EMAIL" to false                         |

  Scenario: an instance takes a boolean of a preset as it is
    Given a preset bundle brings the preset "corp":
      | variable               | value  |
      | PROTOCOL               | oauth2 |
      | REQUIRE_VERIFIED_EMAIL | false  |
    When an instance starts with these variables:
      | variable                | value                        |
      | AUTH_PROVIDERS          | email,corp                   |
      | AUTH_CORP_PRESET        | corp                         |
      | AUTH_CORP_CLIENT_ID     | corp-client                  |
      | AUTH_CORP_CLIENT_SECRET | corp-secret                  |
      | AUTH_CORP_AUTHORIZE_URL | http://127.0.0.1:1/authorize |
      | AUTH_CORP_ACCESS_URL    | http://127.0.0.1:1/token     |
      | AUTH_CORP_PROFILE_URL   | http://127.0.0.1:1/profile   |
    Then these requests get these responses:
      | request     | response               |
      | method: GET | code: 200              |+
      | path: /auth | body:                  |
      |             |   data:                |
      |             |     - name: email      |
      |             |     - name: corp       |
      |             |       protocol: oauth2 |
