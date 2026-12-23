import { router } from 'expo-router';
import { ArrowRight } from 'lucide-react-native';
import { StyleSheet, TextInput, View } from 'react-native';

import { useCatalogue } from '@/api/queries';
import { Button } from '@/components/Button';
import { Field } from '@/components/Field';
import { ScalePressable } from '@/components/Pressable';
import { StepScaffold } from '@/components/StepScaffold';
import { Stepper } from '@/components/Stepper';
import { Text } from '@/components/Text';
import { color, font, radius, space } from '@/design/tokens';
import { closeNewFilm, STEP_COUNT, stepNumber } from '@/lib/newFilmFlow';
import { useNewFilm } from '@/state/newFilm';

const LOGLINE_MAX = 600;
const LOGLINE_MIN = 12;
const LANGUAGES = ['English', 'Tamil', 'Hindi', 'Telugu', 'Spanish', 'No dialogue'];

export default function StoryStep() {
  const { data } = useCatalogue();
  const { logline, minutes, language, format, set } = useNewFilm();
  const range = data?.formats.find((f) => f.id === format)?.target_minutes ?? [1, 10];
  const ready = logline.trim().length >= LOGLINE_MIN;

  return (
    <StepScaffold
      step={stepNumber('story')}
      steps={STEP_COUNT}
      eyebrow="Story"
      title="Tell us the idea"
      subtitle="One or two sentences is enough. Your crew writes the scenes."
      onClose={closeNewFilm}
      footer={<Button title="Review" trailingIcon={ArrowRight} disabled={!ready} onPress={() => router.push('/new/review')} />}
    >
      <View style={styles.stack}>
        <Field label="Logline" aside={`${logline.length}/${LOGLINE_MAX}`}>
          <TextInput
            value={logline}
            onChangeText={(text) => set({ logline: text.slice(0, LOGLINE_MAX) })}
            placeholder="A tea seller in Chennai finds a portal behind his stall on the night of the first monsoon rain."
            placeholderTextColor={color.textTertiary}
            multiline
            textAlignVertical="top"
            selectionColor={color.accent}
            accessibilityLabel="Logline"
            style={styles.input}
          />
        </Field>

        <Field label="Length">
          <Stepper
            label="film length"
            unit={minutes === 1 ? 'minute' : 'minutes'}
            value={minutes}
            min={range[0]}
            max={range[1]}
            onChange={(v) => set({ minutes: v })}
          />
        </Field>

        <Field label="Dialogue language">
          <View style={styles.choices} accessibilityRole="radiogroup">
            {LANGUAGES.map((lang) => {
              const on = language === lang;
              return (
                <ScalePressable
                  key={lang}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: on, checked: on }}
                  haptic="selection"
                  onPress={() => set({ language: lang })}
                  style={[styles.choice, on && styles.choiceOn]}
                >
                  <Text variant="bodyStrong" tone={on ? 'onAccent' : 'secondary'}>
                    {lang}
                  </Text>
                </ScalePressable>
              );
            })}
          </View>
        </Field>
      </View>
    </StepScaffold>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.xxl },
  input: { minHeight: 120, color: color.text, fontFamily: font.regular, fontSize: 17, lineHeight: 24, padding: 0 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  choice: {
    paddingHorizontal: space.lg,
    height: 40,
    justifyContent: 'center',
    borderRadius: radius.pill,
    backgroundColor: color.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
  },
  choiceOn: { backgroundColor: color.accent, borderColor: color.accent },
});
