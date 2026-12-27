-- Fixture for tools/alloy/test.sh: one command of each verdict.
open lib/counter

check Bounded { always C.n <= 2 } for 3 Int, 5 steps expect 0
check NeverTwo { always C.n < 2 } for 3 Int, 5 steps expect 1
run ReachesTwo { eventually C.n = 2 } for 3 Int, 5 steps expect 1
run ReachesThree { eventually C.n = 3 } for 3 Int, 5 steps expect 0
