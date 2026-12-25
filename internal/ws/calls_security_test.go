package ws

import "testing"

func offerEvent(from, to int, callID string) *MessageEvent {
	return &MessageEvent{Type: "call_offer", SenderID: from, ReceiverID: to,
		Payload: map[string]interface{}{"call_id": callID}}
}

func signal(kind string, from, to int, callID string) *MessageEvent {
	return &MessageEvent{Type: kind, SenderID: from, ReceiverID: to,
		Payload: map[string]interface{}{"call_id": callID}}
}

func TestOnlyCallPartiesCanClearPendingCall(t *testing.T) {
	hub := NewHub(nil)
	hub.broadcastSignalingEvent(offerEvent(1, 2, "a"))
	for _, ev := range []*MessageEvent{
		signal("call_hangup", 3, 2, "a"),
		signal("call_reject", 3, 2, "a"),
		signal("call_hangup", 1, 2, "other"),
	} {
		hub.broadcastSignalingEvent(ev)
		if hub.pendingCalls[2] == nil {
			t.Fatalf("pending call cleared by %+v", ev)
		}
	}
	hub.broadcastSignalingEvent(signal("call_hangup", 1, 2, "a"))
	if hub.pendingCalls[2] != nil {
		t.Fatal("caller hangup should clear the pending call")
	}
}

func TestSecondCallerGetsBusy(t *testing.T) {
	hub := NewHub(nil)
	third := &Client{userID: 3, hub: hub, send: make(chan interface{}, 4)}
	hub.clients[3] = third
	hub.broadcastSignalingEvent(offerEvent(1, 2, "a"))
	hub.broadcastSignalingEvent(offerEvent(3, 2, "b"))

	if got := hub.pendingCalls[2].Event.SenderID; got != 1 {
		t.Fatalf("first call was replaced by user %d", got)
	}
	reply := (<-third.send).(*MessageEvent)
	if reply.Type != "call_reject" || reply.Payload["reason"] != "busy" || reply.Payload["call_id"] != "b" {
		t.Fatalf("unexpected reply: %+v", reply)
	}
}

func TestCandidatesQueuedWhileSocketLooksOnline(t *testing.T) {
	hub := NewHub(nil)
	hub.clients[2] = &Client{userID: 2, hub: hub, send: make(chan interface{}, 4)}
	hub.broadcastSignalingEvent(offerEvent(1, 2, "a"))
	hub.broadcastSignalingEvent(signal("ice_candidate", 1, 2, "a"))
	if n := len(hub.pendingCalls[2].Candidates); n != 1 {
		t.Fatalf("queued candidates = %d, want 1", n)
	}
}

func TestClientCannotSpoofCallerIdentity(t *testing.T) {
	db := setupTestDB(t)
	defer db.Close()
	hub := NewHub(db)
	c := &Client{userID: 1, hub: hub}
	go c.handleSignalingEvent(&InboundEvent{Type: "call_offer", ReceiverID: 2,
		Payload: map[string]interface{}{
			"sender_username":     "admin",
			"sender_display_name": "Fake",
			"sender_avatar_url":   "https://evil.example/x.png",
		}})
	ev := (<-hub.broadcast).(*MessageEvent)
	if ev.Payload["sender_username"] != "user1" || ev.Payload["sender_display_name"] == "Fake" ||
		ev.Payload["sender_avatar_url"] == "https://evil.example/x.png" {
		t.Fatalf("spoofed identity kept: %+v", ev.Payload)
	}
}
