import 'package:delta_flutter/core/api/api_client.dart';
import 'package:delta_flutter/features/auth/auth_api.dart';
import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/matches_chat/matches_provider.dart';
import 'package:delta_flutter/features/matches_chat/screens/matches_list_screen.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'session_test.dart' show MemoryTokenStorage;

class _SignedIn extends AuthNotifier {
  @override
  AuthState build() => const AuthState(
        status: AuthStatus.authenticated,
        user: AuthUser(id: 'me', profileComplete: true),
      );
}

class _Api extends MatchesApi {
  _Api() : super(ApiClient(tokenStorage: MemoryTokenStorage()), 'me');

  @override
  Future<List<MatchSummary>> list() async => [
        for (final (name, turn) in [('Ada', null), ('Ben', 2), ('Cleo', 1)])
          MatchSummary(
            matchId: name,
            userId: name,
            displayName: name,
            lastMessage: 'Hi from $name',
            lastMessageAt: '2026-01-01T00:00:00Z',
            yourTurn: turn,
            matchedAt: '2026-01-01T00:00:00Z',
          ),
      ];
}

void main() {
  testWidgets('chats that wait for an answer come first, until something is written', (tester) async {
    final container = ProviderContainer(overrides: [
      authProvider.overrideWith(_SignedIn.new),
      matchesApiProvider.overrideWithValue(_Api()),
    ]);
    addTearDown(container.dispose);
    await tester.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: const MaterialApp(home: MatchesListScreen()),
    ));
    await tester.pumpAndSettle();
    double top(String text) => tester.getTopLeft(find.text(text)).dy;
    expect(top('Your turn'), lessThan(top('Cleo')));
    expect(top('Cleo'), lessThan(top('Ben')));
    expect(top('Ben'), lessThan(top('Conversations')));
    expect(top('Conversations'), lessThan(top('Ada')));

    final matches = container.read(matchesProvider.notifier);
    for (final name in ['Ben', 'Cleo']) {
      matches.receive({
        'id': name, 'conversationId': name, 'senderId': name, 'text': 'Still there?',
        'createdAt': '2026-01-02T00:00:00Z',
      });
    }
    await tester.pumpAndSettle();
    expect(find.text('Your turn'), findsNothing);
    expect(find.text('Still there?'), findsNWidgets(2));
  });
}
