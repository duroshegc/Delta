import 'package:delta_flutter/features/profile/profile_api.dart';
import 'package:delta_flutter/features/profile/profile_models.dart';
import 'package:delta_flutter/features/profile/profile_provider.dart';
import 'package:delta_flutter/features/profile/screens/profile_edit_screen.dart';
import 'package:delta_flutter/features/profile/widgets/interest_editor.dart';
import 'package:delta_flutter/features/profile/widgets/profile_story.dart';
import 'package:delta_flutter/shared/languages.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

Profile _profile(List<String> topics) =>
    Profile(userId: 'me', displayName: 'Ada', birthDate: '1998-05-14', interests: topics);

class _Profile extends ProfileNotifier {
  @override
  ProfileState build() => ProfileState(profile: _profile(['Music', 'Hiking', 'Books']));
}

class _Api implements ProfileApi {
  ProfileDraft? saved;
  @override
  Future<Profile?> update(ProfileDraft draft) async {
    saved = draft;
    return draft.interests == null
        ? Profile(userId: 'me', displayName: 'Ada', birthDate: '1998-05-14', languages: draft.languages!)
        : _profile(draft.interests!);
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Strict extends ProfileNotifier {
  @override
  ProfileState build() => ProfileState(
    profile: Profile(
      userId: 'me', displayName: 'Ada', birthDate: '1998-05-14', gender: 'female', interestedIn: const ['male'], intent: 'serious',
      bio: 'Hello, nice to meet you', interests: const ['Music', 'Hiking', 'Books'], dealbreakers: const ['age'],
    ),
  );

  @override
  Future<void> save() async => saved = state.draft;
  ProfileDraft? saved;
}

void main() {
  testWidgets('keeps saved dealbreakers and lets members change them', (tester) async {
    final profile = _Strict();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [profileProvider.overrideWith(() => profile)],
        child: const MaterialApp(home: ProfileEditScreen()),
      ),
    );
    await tester.pump();
    Future<void> tap(String label) async {
      final tile = find.widgetWithText(SwitchListTile, label);
      await tester.ensureVisible(tile);
      await tester.pumpAndSettle();
      await tester.tap(tile);
      await tester.pump();
    }

    bool on(String label) => tester.widget<SwitchListTile>(find.widgetWithText(SwitchListTile, label)).value;
    expect(on('My age range'), isTrue);
    expect(on('My distance limit'), isFalse);
    await tap('My age range');
    await tap('Same relationship goal');
    expect(on('My age range'), isFalse);
    expect(on('Same relationship goal'), isTrue);
    await tester.tap(find.textContaining('Save'));
    await tester.pump();
    expect(profile.saved?.dealbreakers, ['intent']);
  });

  test('guesses languages from the phone', () {
    const phone = [Locale('nb', 'NO'), Locale('en', 'GB'), Locale('en', 'US'), Locale('tlh')];
    expect(deviceLanguages(phone), ['no', 'en']);
  });

  testWidgets('suggests the language of the phone, and saves only when asked', (tester) async {
    tester.platformDispatcher.localesTestValue = const [Locale('fr', 'CA')];
    addTearDown(tester.platformDispatcher.clearLocalesTestValue);
    final api = _Api();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          profileProvider.overrideWith(_Profile.new),
          profileApiProvider.overrideWithValue(api),
        ],
        child: MaterialApp(
          home: Scaffold(
            body: Consumer(builder: (context, ref, _) {
              final languages = ref.watch(profileProvider).profile!.languages;
              return ProfileStory(
                bio: '',
                prompts: const [],
                photoUrls: const [],
                interests: const [],
                languages: languages,
                onEditLanguages: () => editProfileLanguages(context, languages),
              );
            }),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Add languages'));
    await tester.pumpAndSettle();
    expect(find.byTooltip('Remove French'), findsOneWidget);
    expect(api.saved, isNull);
    await tester.enterText(find.byType(TextField), 'yor');
    await tester.pumpAndSettle();
    await tester.tap(find.text('Yoruba'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Save languages'));
    await tester.pumpAndSettle();
    expect(api.saved?.languages, ['fr', 'yo']);
    expect(api.saved?.interests, isNull);
    expect(find.text('Yoruba'), findsOneWidget);
  });

  testWidgets('edit, search, remove and save custom interests from the profile', (tester) async {
    final api = _Api();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          profileProvider.overrideWith(_Profile.new),
          profileApiProvider.overrideWithValue(api),
        ],
        child: MaterialApp(
          home: Scaffold(
            body: Consumer(
              builder: (context, ref, _) {
                final topics = ref.watch(profileProvider).profile!.interests;
                return ProfileStory(
                  bio: 'A short bio',
                  prompts: const [],
                  photoUrls: const [],
                  interests: topics,
                  onEditInterests: () => editProfileInterests(context, topics),
                );
              },
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Edit interests'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Remove Hiking'));
    await tester.pumpAndSettle();
    final search = find.byType(TextField);
    await tester.enterText(search, 'potter');
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Pottery'));
    await tester.tap(find.text('Pottery'));
    await tester.pumpAndSettle();
    await tester.enterText(search, '  Night   walks ');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    await tester.enterText(search, ' MUSIC ');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Save interests'));
    await tester.pumpAndSettle();
    expect(api.saved?.interests, ['Music', 'Books', 'Pottery', 'Night walks']);
    expect(api.saved?.bio, isNull);
    expect(find.text('Night walks'), findsOneWidget);
    expect(find.text('Hiking'), findsNothing);
  });
}
