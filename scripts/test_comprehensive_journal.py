import copy,unittest
from comprehensive_journal import retain,valid
DAY='2027-01-02'
T0='2027-01-02T12:00:00+08:00'
T1='2027-01-02T13:00:00+08:00'
def row():
    m={'source_id':'503008437','match_no':'013','home':'伯明翰','away':'卡迪夫城','kickoff':'2027-01-02 22:00'}
    m['comprehensive_selection']={'version':1,'identity':[DAY,m['source_id'],m['match_no'],m['home'],m['away'],m['kickoff']],'events':[{'seq':1,'action':'PUBLISH','at':T0,'predicted_at':T0,'play':'胜平负双选','picks':['胜','平']}]}
    return m
def doc(r):return {'sale_day':DAY,'matches':[r]}
class Journal(unittest.TestCase):
    def test_omitted_payload_preserved(self):
        old=row();new=copy.deepcopy(old);del new['comprehensive_selection'];retain(doc(new),doc(old));self.assertEqual(new,old)
    def test_new_event_prefix_preserved(self):
        old=row();new=copy.deepcopy(old)
        new['comprehensive_selection']['events'] += [{'seq':2,'action':'WITHDRAW','target_seq':1,'at':T1,'predicted_at':T1,'reason':'RISK_REVIEW'},{'seq':3,'action':'PUBLISH','at':T1,'predicted_at':T1,'play':'总进球双选','picks':['2','3']}]
        retain(doc(new),doc(old));self.assertEqual(len(new['comprehensive_selection']['events']),3)
        retain(doc(old),doc(new));self.assertEqual(old,new)
    def test_wrong_identity_not_reused(self):
        old=row();new=copy.deepcopy(old);new['source_id']='503008439';retain(doc(new),doc(old));self.assertNotIn('comprehensive_selection',new)
    def test_late_withdrawal_rejected(self):
        old=row();new=copy.deepcopy(old);new['comprehensive_selection']['events'].append({'seq':2,'action':'WITHDRAW','target_seq':1,'at':'2027-01-02T21:50:00+08:00','predicted_at':T1,'reason':'RISK_REVIEW'})
        retain(doc(new),doc(old));self.assertEqual(new,old)
    def test_conflicting_journal_quarantined(self):
        old=row();new=copy.deepcopy(old);new['comprehensive_selection']['events'][0]['picks']=['负','平'];retain(doc(new),doc(old))
        self.assertTrue(new['comprehensive_selection']['quarantined']);self.assertEqual(new['comprehensive_selection']['events'],old['comprehensive_selection']['events'])
    def test_restoration_invalid(self):
        old=row();p=old['comprehensive_selection'];p['events'] += [{'seq':2,'action':'WITHDRAW','target_seq':1,'at':T1,'predicted_at':T1,'reason':'RISK_REVIEW'},{'seq':3,'action':'PUBLISH','at':T1,'predicted_at':T1,'play':'胜平负双选','picks':['胜','平']}]
        self.assertFalse(valid(old,p,DAY))
if __name__=='__main__':unittest.main()
