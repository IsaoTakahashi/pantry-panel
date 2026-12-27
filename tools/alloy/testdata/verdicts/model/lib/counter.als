module lib/counter

-- A counter that only goes up, from 0 to at most 2.
one sig C { var n: one Int }

pred init { C.n = 0 }
pred inc { C.n < 2 and C.n' = plus[C.n, 1] }
pred skip { C.n' = C.n }

fact { init and always (inc or skip) }
