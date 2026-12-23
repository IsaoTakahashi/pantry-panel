---- MODULE Counter ----
\* Fixture for tools/tla/test.sh: one spec whose configs pass, break an
\* invariant, and break a temporal property.
EXTENDS Naturals
CONSTANT Max
VARIABLE x

Init == x = 0
Next == x < Max /\ x' = x + 1
Spec == Init /\ [][Next]_x /\ WF_x(Next)

Bounded == x <= Max
Small == x < 2
ReachesNever == <>(x = Max + 1)
ReachesMax == <>(x = Max)
====
