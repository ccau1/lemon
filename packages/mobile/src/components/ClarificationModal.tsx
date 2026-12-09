import React, { useState } from "react";
import {
  Modal,
  View,
  Text,
  ScrollView,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Button } from "@lemon/shared-ui";

export type ClarificationQuestion = {
  from: string
  question: string
  askedAt: string
}

/**
 * Batch clarification modal: every pending question with its own input,
 * submitted once. Empty answers mean "no preference — the AI decides".
 */
export default function ClarificationModal({
  visible,
  questions,
  submitting,
  onSubmit,
  onClose,
}: {
  visible: boolean
  questions: ClarificationQuestion[]
  submitting?: boolean
  onSubmit: (answers: Array<{ question: string; answer: string }>) => void
  onClose: () => void
}) {
  const [answers, setAnswers] = useState<string[]>(questions.map(() => ""))
  const [reviewing, setReviewing] = useState(false)

  React.useEffect(() => {
    if (visible) {
      setAnswers(questions.map(() => ""))
      setReviewing(false)
    }
  }, [visible, questions])

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>
              {reviewing ? "Review answers" : `Clarification needed (${questions.length})`}
            </Text>
            <TouchableOpacity onPress={onClose} hitSlop={8}>
              <Ionicons name="close" size={20} color="#6b7280" />
            </TouchableOpacity>
          </View>
          <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
            {!reviewing &&
              questions.map((q, i) => (
                <View key={i} style={styles.questionCard}>
                  <Text style={styles.from}>From agent ({q.from})</Text>
                  <Text style={styles.question}>{q.question}</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Your answer... (empty = AI decides)"
                    value={answers[i]}
                    onChangeText={(t) => setAnswers((prev) => prev.map((a, idx) => (idx === i ? t : a)))}
                    multiline
                  />
                </View>
              ))}
            {reviewing &&
              questions.map((q, i) => (
                <View key={i} style={styles.questionCard}>
                  <Text style={styles.question}>{q.question}</Text>
                  <Text style={answers[i].trim() ? styles.answer : styles.answerEmpty}>
                    {answers[i].trim() || "No preference — AI decides"}
                  </Text>
                </View>
              ))}
          </ScrollView>
          <View style={styles.footer}>
            {reviewing && (
              <View style={{ flex: 1, marginRight: 8 }}>
                <Button title="Edit" variant="secondary" onPress={() => setReviewing(false)} disabled={submitting} />
              </View>
            )}
            <View style={{ flex: 1 }}>
              {reviewing ? (
                <Button
                  title={submitting ? "Submitting..." : "Confirm & submit"}
                  onPress={() => onSubmit(questions.map((q, i) => ({ question: q.question, answer: answers[i].trim() })))}
                  disabled={submitting}
                />
              ) : (
                <Button title="Review answers" onPress={() => setReviewing(true)} />
              )}
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.4)", justifyContent: "flex-end" },
  sheet: {
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    padding: 16,
    maxHeight: "85%",
  },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 12 },
  title: { fontSize: 16, fontWeight: "700", color: "#111827" },
  scroll: { flexGrow: 0 },
  questionCard: {
    backgroundColor: "#fffbeb",
    borderWidth: 1,
    borderColor: "#fcd34d",
    borderRadius: 10,
    padding: 12,
    marginBottom: 10,
  },
  from: { fontSize: 10, fontWeight: "700", color: "#b45309", textTransform: "uppercase", marginBottom: 4 },
  question: { fontSize: 13, color: "#1f2937", lineHeight: 19, marginBottom: 8 },
  answer: { fontSize: 13, color: "#111827" },
  answerEmpty: { fontSize: 13, color: "#9ca3af", fontStyle: "italic" },
  input: {
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#d1d5db",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    color: "#111827",
    minHeight: 40,
  },
  footer: { flexDirection: "row", marginTop: 8 },
});
