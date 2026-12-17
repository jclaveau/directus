Feature: Verifying a hash costs at most what the instance's own hash costs

  - The hash of POST /utils/hash/verify and of the GraphQL utils_hash_verify
  is the caller's, sent by anybody: its argon2 parameters set how long,
  how much memory and how many threads the verify takes.
  - The instance runs with no HASH_* variable, so it hashes with the argon2
  defaults: HASH_MEMORY_COST 65536, HASH_TIME_COST 3, HASH_PARALLELISM 4.
  - A request authenticates as the admin unless its cell says "as: public".
  - Each hash below is an argon2id PHC string; the parameters it asks are
  the m=, p= and t= of its third part. A refused hash only asks one step
  above the instance's, so a verify that still runs stays fast.


  Scenario: a hash asking more time, threads or memory than the instance's is refused
    Then these requests get these responses:
      | request                                    | response                      |
      | as: public                                 | code: 400                     |+
      | method: POST                               | body:                         |
      | path: /utils/hash/verify                   |   errors:                     |
      | payload:                                   |     - message: >-             |
      |   string: any                              |         Invalid payload.      |
      |   hash: "$argon2id$v=19$m=65536,p=4,t=4$\  |         "hash" asks t=4,      |
      |     HohNQ1efIzEc0dGNOhQuUA$\               |         above this            |
      |     iPYCxTPTugI+6p68vfrgHStez6gXW/riDZ1jG\ |         instance's            |
      |     1xO5sc"                                |         HASH_TIME_COST 3.     |
      |                                            |       extensions:             |
      |                                            |         code: INVALID_PAYLOAD |
      | as: public                                 | code: 400                     |+
      | method: POST                               | body:                         |
      | path: /utils/hash/verify                   |   errors:                     |
      | payload:                                   |     - message: >-             |
      |   string: any                              |         Invalid payload.      |
      |   hash: "$argon2id$v=19$m=65536,p=5,t=3$\  |         "hash" asks p=5,      |
      |     5VR3FFyvE9tip21UijYTpg$\               |         above this            |
      |     KsQ+Da9t+g+csj+RmQR7f2uQB0fdUlfg1SrFg\ |         instance's            |
      |     NxdQmg"                                |         HASH_PARALLELISM 4.   |
      |                                            |       extensions:             |
      |                                            |         code: INVALID_PAYLOAD |
      | as: public                                 | code: 400                     |+
      | method: POST                               | body:                         |
      | path: /utils/hash/verify                   |   errors:                     |
      | payload:                                   |     - message: >-             |
      |   string: any                              |         Invalid payload.      |
      |   hash: "$argon2id$v=19$m=65537,p=4,t=3$\  |         "hash" asks m=65537,  |
      |     hJSxmdXwDuMQ8DF1sLx+Ww$\               |         above this            |
      |     qmed3RLGRM1h7mP8k1ReyozDP2C7WU/Osu3N0\ |         instance's            |
      |     cPWzL4"                                |         HASH_MEMORY_COST      |
      |                                            |         65536.                |
      |                                            |       extensions:             |
      |                                            |         code: INVALID_PAYLOAD |
      | method: POST                               | code: 400                     |+
      | path: /utils/hash/verify                   | body:                         |
      | payload:                                   |   errors:                     |
      |   string: any                              |     - message: >-             |
      |   hash: "$argon2id$v=19$m=65536,p=4,t=4$\  |         Invalid payload.      |
      |     HohNQ1efIzEc0dGNOhQuUA$\               |         "hash" asks t=4,      |
      |     iPYCxTPTugI+6p68vfrgHStez6gXW/riDZ1jG\ |         above this            |
      |     1xO5sc"                                |         instance's            |
      |                                            |         HASH_TIME_COST 3.     |
      |                                            |       extensions:             |
      |                                            |         code: INVALID_PAYLOAD |

  Scenario: a hash at or below the instance's parameters is verified as before
    Then these requests get these responses:
      | request                                    | response      |
      | as: public                                 | code: 200     |+
      | method: POST                               | body:         |
      | path: /utils/hash/verify                   |   data: true  |
      | payload:                                   |               |
      |   string: right                            |               |
      |   hash: "$argon2id$v=19$m=65536,p=4,t=3$\  |               |
      |     WJ6l53uCIZGGFHndoSEjqQ$\               |               |
      |     bB+ZhLOr7287b0C3DtizRV2OgBkNps9Puu5qa\ |               |
      |     MY6U78"                                |               |
      | as: public                                 | code: 200     |+
      | method: POST                               | body:         |
      | path: /utils/hash/verify                   |   data: false |
      | payload:                                   |               |
      |   string: wrong                            |               |
      |   hash: "$argon2id$v=19$m=65536,p=4,t=3$\  |               |
      |     WJ6l53uCIZGGFHndoSEjqQ$\               |               |
      |     bB+ZhLOr7287b0C3DtizRV2OgBkNps9Puu5qa\ |               |
      |     MY6U78"                                |               |
      | as: public                                 | code: 200     |+
      | method: POST                               | body:         |
      | path: /utils/hash/verify                   |   data: true  |
      | payload:                                   |               |
      |   string: right                            |               |
      |   hash: "$argon2id$v=19$m=65536,p=4,t=2$\  |               |
      |     kMF2cSaPKgNgPXf9tUJgKw$\               |               |
      |     bRwdrrSKr7rbc2IAfOugSuAhWzoUaU24jW7xk\ |               |
      |     iZKcsc"                                |               |

  Scenario: a string that is no argon2 hash is refused as before
    Then these requests get these responses:
      | request                  | response                      |
      | as: public               | code: 400                     |+
      | method: POST             | body:                         |
      | path: /utils/hash/verify |   errors:                     |
      | payload:                 |     - message: >-             |
      |   string: any            |         Invalid payload.      |
      |   hash: not-a-hash       |         Invalid "hash" or     |
      |                          |         "string".             |
      |                          |       extensions:             |
      |                          |         code: INVALID_PAYLOAD |

  Scenario: graphql utils_hash_verify refuses the same hash as the REST route
    Then these requests get these responses:
      | request                                      | response                       |
      | as: public                                   | code: 200                      |+
      | method: POST                                 | body:                          |
      | path: /graphql/system                        |   data:                        |
      | payload:                                     |     utils_hash_verify: null    |
      |   query: >-                                  |   errors:                      |
      |     mutation ($hash: String!) {              |     - message: >-              |
      |     utils_hash_verify(string: "any",         |         Invalid payload.       |
      |     hash: $hash) }                           |         "hash" asks t=4, above |
      |   variables:                                 |         this instance's        |
      |     hash: "$argon2id$v=19$m=65536,p=4,t=4$\  |         HASH_TIME_COST 3.      |
      |       HohNQ1efIzEc0dGNOhQuUA$\               |       extensions:              |
      |       iPYCxTPTugI+6p68vfrgHStez6gXW/riDZ1jG\ |         code: INVALID_PAYLOAD  |
      |       1xO5sc"                                |                                |

  Scenario: graphql utils_hash_verify refuses a string that is no hash as the REST route
    Then these requests get these responses:
      | request                                | response                       |
      | as: public                             | code: 200                      |+
      | method: POST                           | body:                          |
      | path: /graphql/system                  |   data:                        |
      | payload:                               |     utils_hash_verify: null    |
      |   query: >-                            |   errors:                      |
      |     mutation { utils_hash_verify(      |     - message: >-              |
      |     string: "any", hash: "not-a-hash") |         Invalid payload.       |
      |     }                                  |         Invalid "hash" or      |
      |                                        |         "string".              |
      |                                        |       extensions:              |
      |                                        |         code: INVALID_PAYLOAD  |
