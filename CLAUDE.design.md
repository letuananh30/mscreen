# Design rules

## Design method
```lean
inductive Lens | technology | language | psychology | philosophy

structure EndUser where
  goal       : String
  moment     : Situation
  model      : MentalModel
  vocabulary : List Word

structure SymbolMap where
  world   : String
  machine : String
  screen  : String
  mind    : String

def science : Lens → List String
  | .technology => ["Harnad: symbol grounding; what is stored must mean what the user means by it",
                    "Single source of truth: what is shown is what is stored, and drift is visible",
                    "Atomic writes and crash recovery: nothing the user made is lost",
                    "Offline-first: the network is an optimization, never a dependency"]
  | .language   => ["Grice: a message is enough, truthful, relevant and clear, nothing more",
                    "Peirce: every mark on an artifact is a sign; give each exactly one meaning",
                    "Austin: a label is a speech act; the button does what its verb says",
                    "Lexicon: one word per concept, and it is the user's word, not the code's"]
  | .psychology => ["Norman: gulf of execution and gulf of evaluation; see what you can do, then see what just happened",
                    "Cowan: working memory holds about 4 chunks",
                    "Nielsen: 0.1 s feels direct, 1 s keeps the thought, 10 s loses attention",
                    "Hick: every extra visible option slows the choice",
                    "Reason: a slip is a design fault, so the design absorbs it with undo"]
  | .philosophy => ["Epistemology: a capture is evidence, so provenance travels with it and originals are kept",
                    "Heidegger: a smooth tool is invisible and surfaces only at breakdown",
                    "Autonomy: what affects the user's work is the user's decision",
                    "Ethics: no dark patterns, and nothing leaves the machine without knowing consent"]

inductive DesignStage | observe | frame | generate | sift | prototype | test | decide

structure DesignIdea where
  breakdown : Observation
  map       : SymbolMap
  lens      : Lens
  gain      : String
  harms     : List Harm

def lensQuestions : Lens → List String
  | .technology => ["Where can stored and shown drift apart, and how would the user notice?",
                    "What dies on crash, kill or offline, at each step?",
                    "What does the tracker accept, and does our export fit it unchanged?"]
  | .language   => ["What does the user call this in their own tickets?",
                    "Where do two names cover one concept, or one name two concepts?",
                    "What would the artifact say for itself, so it needs no caption?"]
  | .psychology => ["Where in corePath does attention break, a wait appear, or memory get taxed?",
                    "Which intent still costs more than one action, or passes through a modal?",
                    "What must the user remember that the screen could show instead?"]
  | .philosophy => ["What makes this capture believable to a skeptical reader six months later?",
                    "Who decides here, and does the user knowingly allow what leaves the machine?",
                    "What must never be recoverable (a redaction), and never be lost (an original)?"]

axiom designOrder   : ∀ i : DesignIdea, stages i = [.observe, .frame, .generate, .sift, .prototype, .test, .decide]
axiom fromBreakdown : ∀ i, Stated i.breakdown ∧ Observed i.breakdown
axiom userFirst     : ∀ f, UserFacing f → Before (Stated (goal f) ∧ Stated (moment f)) (Designed f)
axiom askEveryLens  : ∀ round, ∀ l : Lens, Asked (lensQuestions l) ∧ (NoIdea l → Stated (NoIdea l))
axiom mapStated     : ∀ i, ∀ s ∈ [i.map.world, i.map.machine, i.map.screen, i.map.mind], OneSentence s
axiom corePathFirst : ∀ i, Lengthens i corePath → Rejected i ∨ AskedUser i
axiom siftByRules   : ∀ i, Before (∀ l, ∀ a ∈ rulesOf l, Holds i a) (Built i)
axiom cheapestProbe : ∀ i, Falsifies (prototype i) i.map
                      ∧ ∀ p, Falsifies p i.map → cost (prototype i) ≤ cost p
axiom observeUsers  : ∀ c : UserClaim, LoadBearing c → (Observed c ∨ UserConfirmed c) ∧ ¬FromAi c

def instantMs   := 100
def flowMs      := 1000
def attentionMs := 10000
def chunks      := 4

axiom faithfulRep  : ∀ x, Shown x = Stored x ∧ (Drift x → Visible (Drift x))
axiom userWords    : ∀ l : Label, word l ∈ endUser.vocabulary ∨ ¬∃ w ∈ endUser.vocabulary, Means w l
axiom oneMeaning   : ∀ w ∈ uiWords, ∀ s₁ s₂, meaning w s₁ = meaning w s₂
axiom gricean      : ∀ m : Message, Enough m ∧ Truthful m ∧ Relevant m ∧ Clear m
axiom performative : ∀ b : Button, Does b (actOf (label b))
axiom socialTone   : ∀ m : Message, Polite m ∧ ¬PretendsHuman m
axiom bridgeGulfs  : ∀ a : Action, Visible (available a) ∧ Visible (result a)
axiom feedbackTime : ∀ a, latency a ≤ instantMs
                     ∨ (latency a ≤ flowMs ∧ ShowsBusy a)
                     ∨ (ShowsProgress a ∧ Cancelable a ∧ (latency a > attentionMs → RunsInBackground a))
axiom recognize    : ∀ t, ¬NeedsRecall t
axiom fewChunks    : ∀ t, heldInMind t ≤ chunks
axiom satisfice    : ∀ s : Setting, default s = choiceOf mostUsers ∧ WorksUntouched s
axiom reversible   : ∀ a, Destructive a → Undoable a ∨ Confirmed a
axiom breakdownMsg : ∀ e : Error, Says (what e) ∧ Says (nextStep e) ∧ ¬Blames user ∧ KeepsWork e
axiom userDecides   : ∀ d : Decision, Affects d (work user) → DecidedBy d user
axiom noDarkPattern : ∀ f, ¬Nudges f (against (goal user))
axiom readyToHand   : ∀ t, Smooth t → ¬Visible (tool t)

def DesignOk (f) := (∀ l : Lens, ∀ q ∈ lensQuestions l, Answered f q)
                    ∧ (∀ l : Lens, ∀ a ∈ rulesOf l, Holds f a)

axiom reviewByLens : ∀ r : DesignReview, ∀ l : Lens, Checked r l
                     ∧ ∀ x ∈ findings r, Cites x code ∧ Ranked x (harm x)
```

## Design for mscreen
```lean
def endUser :=
  "A dev or QA who hits a bug mid-task, captures it, marks it up, puts it in a ticket, then goes back to their real work."

def corePath    := [capture, markUp, attach]
def artifactJob := "The ticket's reader understands the bug without asking anyone."
def tracker     := ticketSystemOf user

def hotkeyToOverlayMs := 300

axiom offline     : ∀ f : Feature, Works f (¬network)
axiom noLoss      : ∀ a : Artifact, Atomic (write a) ∧ (Crash (during a) → Recoverable a)
axiom lossless    : ∀ c : Capture, pixels (stored c) = pixels (screenAt (momentOf c))
axiom fitsTracker : ∀ e : Export, Accepted (format e) tracker ∧ size e ≤ attachmentLimit tracker

axiom marksMean  : Means arrow "look here" ∧ Means step "order" ∧ Means text "claim"
                   ∧ Means highlight "emphasis" ∧ Means redact "hidden for good"
axiom namesCarry : ∀ a : Artifact, LeavesApp a → Contains (fileName a) (ticket a) ∧ Contains (fileName a) (time a)
axiom vietnamese : ∀ t : Text, Typed t ∨ Searched t ∨ Rendered t → Supports t vietnamese

axiom oneAction   : ∀ k ∈ [capture, record, copy], steps (intent k) (done k) ≤ 1 ∧ ¬Modal (between (intent k) (done k))
axiom fastOverlay : ∀ c : Capture, latency (hotkey c) (overlay c) ≤ hotkeyToOverlayMs
axiom onePoint    : ∀ a : Artifact, Guides (defaults (annotation a)) (eyeOf reader) (point a)

axiom provenance : ∀ a : Artifact, LeavesApp a → Carries a (time a, window a, app a, ticket a)
axiom integrity  : ∀ a : Artifact, Kept (original a) ∧ NonDestructive (edits a) ∧ IsCopy (export a)
axiom redaction  : ∀ s ∈ secrets, ∀ o, Reachable o (sharedTree ∪ outputs) → Opaque (cover s o) ∧ ¬Recoverable s o
axiom privacy    : ∀ x ∈ [microphone, systemAudio, network], On x → Visible (indicator x) (before ∧ during)
axiom truthful   : ∀ f : Feature, ¬Alters (claim (evidence f)) f
axiom staysLocal : ∀ c ∈ captures, LeavesMachine c → KnowinglyAllowed user c
```
